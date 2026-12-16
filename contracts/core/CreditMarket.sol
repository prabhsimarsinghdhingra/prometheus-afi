// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {IOracle} from "../interfaces/IOracle.sol";
import {CollateralLedger} from "./CollateralLedger.sol";
import {PrometheusMarket} from "./PrometheusMarket.sol";

/// @title CreditMarket (engine 05)
/// @notice Pooled fixed-rate lending where borrowing capacity = collateral LTV + DISCOUNTED, VERIFIED protection.
///         Protection (PrometheusMarket buyer tokens) only counts if the series is Active, pays in the loan asset,
///         outlasts the loan, and the oracle is currently healthy. It is haircut for basis/counterparty/liquidity risk
///         and a hard cap keeps total debt below hardCapBps of collateral value: risk transfer never creates solvency from nothing.
///         Collateral is held in CollateralLedger (no double pledging). Default waterfall: collateral -> protection payout -> lenders' loss.
contract CreditMarket is ERC1155Holder, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant YEAR = 365 days;
    enum Status { None, Open, Repaid, Liquidated }

    struct Loan {
        address borrower; Status status; uint64 start; uint64 maturity;
        uint256 collateral; uint256 pledgeId; uint256 principal;
        uint256 protSeries; uint256 protUnits; uint256 shortfall; bool protClaimed;
    }

    IERC20 public immutable loanAsset;
    IERC20 public immutable collateralAsset;
    IOracle public immutable priceOracle;           // loan base units per collateral base unit, 1e18-scaled
    CollateralLedger public immutable ledger;
    PrometheusMarket public immutable protection;
    uint16 public immutable ltvBps;
    uint16 public immutable hardCapBps;
    uint16 public immutable liqThresholdBps;
    uint16 public immutable protectionHaircutBps;
    uint16 public immutable rateBps;
    uint16 public immutable liquidationBonusBps;
    uint32 public immutable maxDuration;
    uint32 public immutable grace;

    uint256 public totalAssets;   // cash + outstanding principal + accrued interest - realised losses
    uint256 public totalShares;
    uint256 public lent;
    mapping(address => uint256) public shares;
    mapping(uint256 => Loan) public loans;
    uint256 public loanCount;

    event Supplied(address indexed lender, uint256 amount, uint256 shares);
    event Withdrawn(address indexed lender, uint256 amount, uint256 shares);
    event Borrowed(uint256 indexed id, address indexed borrower, uint256 collateral, uint256 principal, uint256 protSeries, uint256 protUnits);
    event Repaid(uint256 indexed id, uint256 paid);
    event Liquidated(uint256 indexed id, address indexed liquidator, uint256 seized, uint256 paid, uint256 shortfall);
    event ShortfallCovered(uint256 indexed id, uint256 covered, uint256 surplusToBorrower);

    error BadParams(); error Insufficient(); error NotOpen(); error Healthy(); error NotEligible(); error TooMuchDebt(); error NotClaimable();

    struct Config {
        IERC20 loanAsset; IERC20 collateralAsset; IOracle priceOracle; CollateralLedger ledger; PrometheusMarket protection;
        uint16 ltvBps; uint16 hardCapBps; uint16 liqThresholdBps; uint16 protectionHaircutBps; uint16 rateBps;
        uint16 liquidationBonusBps; uint32 maxDuration; uint32 grace;
    }

    constructor(Config memory c) {
        if (c.ltvBps >= c.liqThresholdBps || c.liqThresholdBps > c.hardCapBps + 1500 || c.hardCapBps > 10_000 || c.protectionHaircutBps > 10_000
            || c.liquidationBonusBps > 2000 || c.maxDuration == 0) revert BadParams();
        loanAsset = c.loanAsset; collateralAsset = c.collateralAsset; priceOracle = c.priceOracle; ledger = c.ledger; protection = c.protection;
        ltvBps = c.ltvBps; hardCapBps = c.hardCapBps; liqThresholdBps = c.liqThresholdBps; protectionHaircutBps = c.protectionHaircutBps;
        rateBps = c.rateBps; liquidationBonusBps = c.liquidationBonusBps; maxDuration = c.maxDuration; grace = c.grace;
    }

    // ── lenders ──
    function supply(uint256 amount) external nonReentrant returns (uint256 s) {
        s = totalShares == 0 ? amount : (amount * totalShares) / totalAssets;
        if (s == 0) revert BadParams();
        loanAsset.safeTransferFrom(msg.sender, address(this), amount);
        totalAssets += amount; totalShares += s; shares[msg.sender] += s;
        emit Supplied(msg.sender, amount, s);
    }

    function withdraw(uint256 s) external nonReentrant returns (uint256 amount) {
        amount = (s * totalAssets) / totalShares;
        if (amount > totalAssets - lent) revert Insufficient(); // only idle cash is withdrawable
        shares[msg.sender] -= s; totalShares -= s; totalAssets -= amount;
        loanAsset.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount, s);
    }

    // ── views ──
    function collateralValue(uint256 amount) public view returns (uint256) {
        (bool ok, uint256 p) = priceOracle.read();
        if (!ok) revert NotEligible();
        return (amount * p) / 1e18;
    }

    function protectionCredit(uint256 series, uint256 units, uint64 maturity) public view returns (uint256) {
        if (units == 0) return 0;
        PrometheusMarket.Series memory s = protection.getSeries(series);
        if (s.state != PrometheusMarket.State.Active || address(s.asset) != address(loanAsset) || s.end < maturity || s.breachSince != 0) revert NotEligible();
        (bool ok, uint256 r) = s.oracle.read();
        if (!ok || r < s.threshold) revert NotEligible();
        return (units * (10_000 - protectionHaircutBps)) / 10_000;
    }

    function maxDebt(uint256 collateral, uint256 series, uint256 units, uint64 maturity) public view returns (uint256) {
        uint256 cv = collateralValue(collateral);
        uint256 raw = (cv * ltvBps) / 10_000 + protectionCredit(series, units, maturity);
        uint256 cap = (cv * hardCapBps) / 10_000;
        return raw < cap ? raw : cap;
    }

    function debtOf(uint256 id) public view returns (uint256) {
        Loan storage l = loans[id];
        return l.principal + (l.principal * rateBps * (block.timestamp - l.start)) / (10_000 * YEAR);
    }

    function isLiquidatable(uint256 id) public view returns (bool) {
        Loan storage l = loans[id];
        if (l.status != Status.Open) return false;
        if (block.timestamp > uint256(l.maturity) + grace) return true;
        return debtOf(id) > (collateralValue(l.collateral) * liqThresholdBps) / 10_000; // protection ignored for health
    }

    // ── borrowers ──
    /// @dev Borrower must have deposited `collateral` into the ledger, called ledger.setOperator(this, true),
    ///      and (if using protection) setApprovalForAll(this) on the PrometheusMarket tokens.
    function borrow(uint256 collateral, uint256 amount, uint32 duration, uint256 protSeries, uint256 protUnits)
        external nonReentrant returns (uint256 id)
    {
        if (duration == 0 || duration > maxDuration || amount == 0) revert BadParams();
        if (amount > totalAssets - lent) revert Insufficient();
        uint64 maturity = uint64(block.timestamp + duration);
        uint256 atMaturity = amount + (amount * rateBps * duration) / (10_000 * YEAR);
        if (atMaturity > maxDebt(collateral, protSeries, protUnits, maturity)) revert TooMuchDebt();
        id = ++loanCount;
        loans[id] = Loan(msg.sender, Status.Open, uint64(block.timestamp), maturity, collateral, 0, amount, protSeries, protUnits, 0, false);
        lent += amount;
        loans[id].pledgeId = ledger.pledgeFor(msg.sender, address(collateralAsset), collateral, bytes32(id));
        if (protUnits > 0) protection.safeTransferFrom(msg.sender, address(this), protection.tokenId(protSeries, 0), protUnits, "");
        loanAsset.safeTransfer(msg.sender, amount);
        emit Borrowed(id, msg.sender, collateral, amount, protSeries, protUnits);
    }

    function repay(uint256 id) external nonReentrant {
        Loan storage l = loans[id];
        if (l.status != Status.Open) revert NotOpen();
        uint256 debt = debtOf(id);
        loanAsset.safeTransferFrom(msg.sender, address(this), debt);
        l.status = Status.Repaid;
        lent -= l.principal;
        totalAssets += debt - l.principal;
        ledger.release(l.pledgeId);
        if (l.protUnits > 0) protection.safeTransferFrom(address(this), l.borrower, protection.tokenId(l.protSeries, 0), l.protUnits, "");
        emit Repaid(id, debt);
    }

    function liquidate(uint256 id) external nonReentrant {
        Loan storage l = loans[id];
        if (l.status != Status.Open) revert NotOpen();
        if (!isLiquidatable(id)) revert Healthy();
        uint256 debt = debtOf(id);
        (bool priceOk, uint256 price) = priceOracle.read();
        if (!priceOk || price == 0) revert NotEligible(); // never liquidate on an invalid/disagreeing oracle
        uint256 needColl = (debt * (10_000 + uint256(liquidationBonusBps)) * 1e18 + 10_000 * price - 1) / (10_000 * price); // ceil, single division
        uint256 seize; uint256 pay;
        if (needColl >= l.collateral) {
            seize = l.collateral;
            pay = (seize * price * 10_000) / (1e18 * (10_000 + uint256(liquidationBonusBps)));
            if (pay > debt) pay = debt;
        } else {
            seize = needColl; pay = debt;
        }
        // effects first, interactions after (checks-effects-interactions)
        l.status = Status.Liquidated;
        lent -= l.principal;
        if (pay >= l.principal) totalAssets += pay - l.principal; else totalAssets -= (l.principal - pay);
        l.shortfall = debt - pay;
        loanAsset.safeTransferFrom(msg.sender, address(this), pay);
        ledger.seize(l.pledgeId, seize, msg.sender);
        ledger.release(l.pledgeId); // any remainder goes back to the borrower
        if (l.shortfall == 0 && l.protUnits > 0) {
            l.protClaimed = true; // flag set before the token transfer
            protection.safeTransferFrom(address(this), l.borrower, protection.tokenId(l.protSeries, 0), l.protUnits, "");
        }
        emit Liquidated(id, msg.sender, seize, pay, l.shortfall);
    }

    /// @notice After a liquidation left a shortfall, claim the protection payout and apply it to lenders first.
    function coverShortfall(uint256 id) external nonReentrant {
        Loan storage l = loans[id];
        if (l.status != Status.Liquidated || l.shortfall == 0 || l.protUnits == 0 || l.protClaimed) revert NotClaimable();
        PrometheusMarket.Series memory s = protection.getSeries(l.protSeries);
        if (s.state != PrometheusMarket.State.Settled) revert NotClaimable();
        l.protClaimed = true;
        uint256 got = protection.claimPayout(l.protSeries, l.protUnits); // trusted immutable market: returns exactly what it transferred
        uint256 cover = got < l.shortfall ? got : l.shortfall;
        totalAssets += cover;
        l.shortfall -= cover;
        uint256 surplus = got - cover;
        if (surplus > 0) loanAsset.safeTransfer(l.borrower, surplus);
        emit ShortfallCovered(id, cover, surplus);
    }
}
