// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IOracle} from "../interfaces/IOracle.sol";
import {PrismRegistry} from "../PrismRegistry.sol";

/// @title PrometheusMarket
/// @notice Permissionless, fully-collateralised parametric protection markets with competitive
///         tranche underwriting auctions and a deterministic loss waterfall.
///
/// Lifecycle:  Auction -> (finalize) -> Active -> (poke trigger | expiry) -> Settled
///                    \-> Cancelled (tranche under-filled, or stale)
///
/// Design invariants (see test/Market.test.js):
///  * maxPayout == sum(tranche sizes); every unit of coverage is backed 1:1 by escrowed collateral.
///  * Tranches allocate loss, they never multiply capital: sum(losses) == payout <= maxPayout.
///  * Three distinct claims: protection buyer (id*4+0), junior (id*4+1), mezzanine (id*4+2), senior (id*4+3).
///  * No admin, no upgrade, no pause. Collateral is held idle (never lent out) so payouts are immediately liquid.
///  * Auction ordering is computed off-chain by anyone, verified on-chain (strict, complete, uniform price).
contract PrometheusMarket is ERC1155, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant JUNIOR = 0;
    uint8 public constant MEZZ = 1;
    uint8 public constant SENIOR = 2;
    uint256 public constant MAX_QUOTES = 128; // per tranche, bounds finalize gas
    uint256 public constant MAX_RATE_BPS = 10_000;
    uint256 public constant YEAR = 365 days;
    uint256 public constant STALE_AFTER = 7 days; // liveness: anyone can cancel an unfinalised auction

    PrismRegistry public immutable registry;
    address public immutable feeRecipient;
    uint16 public immutable protocolFeeBps; // share of premium, <= 20%

    enum State { None, Auction, Active, Settled, Cancelled }

    struct Params {
        IERC20 asset;
        IOracle oracle;
        bytes32 specHash;
        uint256[3] sizes; // junior, mezz, senior collateral sizes
        uint256 threshold; // breach when oracle ratio < threshold (1e18 scale)
        uint256 floor; // full severity at ratio <= floor
        uint32 observation; // seconds a breach must persist
        uint32 auctionDuration;
        uint32 coverageDuration;
    }

    struct Series {
        IERC20 asset;
        IOracle oracle;
        bytes32 specHash;
        State state;
        uint64 auctionEnd;
        uint64 start;
        uint64 end;
        uint32 coverageDuration;
        uint32 observation;
        uint64 breachSince;
        uint256 threshold;
        uint256 floor;
        uint256 maxPayout;
        uint256[3] sizes;
        uint256[3] rates; // cleared annualised premium bps per tranche
        uint256 coverageSold;
        uint256 premiumPool;
        uint256 severity; // 1e18
        uint256 payoutTotal;
        uint256[3] redeemable; // collateral + premium owed to each tranche after settlement
    }

    struct Quote {
        address underwriter;
        uint128 capacity;
        uint128 filled;
        uint16 rateBps;
        bool claimed;
    }

    uint256 public seriesCount;
    mapping(uint256 => Series) private _series;
    mapping(uint256 => mapping(uint256 => Quote[])) private _quotes; // id => tranche => quotes
    mapping(address => uint256) public accruedFees;

    event SeriesCreated(uint256 indexed id, address indexed creator, bytes32 indexed specHash, address asset, address oracle, uint256 maxPayout, uint64 auctionEnd);
    event QuoteSubmitted(uint256 indexed id, uint8 indexed tranche, uint256 idx, address indexed underwriter, uint128 capacity, uint16 rateBps);
    event AuctionFinalized(uint256 indexed id, uint256 juniorRate, uint256 mezzRate, uint256 seniorRate, uint64 start, uint64 end);
    event SeriesCancelled(uint256 indexed id);
    event ProtectionBought(uint256 indexed id, address indexed buyer, uint256 coverage, uint256 premium);
    event BreachObserved(uint256 indexed id, uint64 since, uint256 ratio);
    event BreachCleared(uint256 indexed id, uint256 ratio);
    event SeriesSettled(uint256 indexed id, uint256 severity, uint256 payoutTotal);
    event PositionClaimed(uint256 indexed id, uint8 indexed tranche, uint256 idx, uint256 minted, uint256 refunded);
    event TrancheRedeemed(uint256 indexed id, uint8 indexed tranche, address indexed holder, uint256 tokens, uint256 paid);
    event PayoutClaimed(uint256 indexed id, address indexed holder, uint256 tokens, uint256 paid);

    error BadParams();
    error UnknownSpec();
    error OracleNotReady();
    error WrongState();
    error TooManyQuotes();
    error BadOrdering();
    error NotUnderwriter();
    error AlreadyClaimed();
    error Slippage();
    error BreachInProgress();
    error NotExpired();
    error FeeOnTransfer();
    error Exhausted();

    constructor(PrismRegistry registry_, address feeRecipient_, uint16 protocolFeeBps_) ERC1155("") {
        if (address(registry_) == address(0) || feeRecipient_ == address(0) || protocolFeeBps_ > 2000) revert BadParams();
        registry = registry_;
        feeRecipient = feeRecipient_;
        protocolFeeBps = protocolFeeBps_;
    }

    // ───────────────────────────── ids ─────────────────────────────
    function tokenId(uint256 id, uint8 kind) public pure returns (uint256) {
        return id * 4 + kind; // 0 protection, 1 junior, 2 mezz, 3 senior
    }

    // ───────────────────────────── creation ─────────────────────────────
    function createSeries(Params calldata p) external returns (uint256 id) {
        if (!registry.exists(p.specHash)) revert UnknownSpec();
        uint256 total = p.sizes[0] + p.sizes[1] + p.sizes[2];
        if (
            total == 0 || total > type(uint128).max || p.floor >= p.threshold || p.auctionDuration == 0
                || p.coverageDuration == 0 || p.observation > p.coverageDuration || address(p.asset) == address(0)
        ) revert BadParams();
        (bool ok, uint256 ratio) = p.oracle.read();
        if (!ok || ratio < p.threshold) revert OracleNotReady();

        id = ++seriesCount;
        Series storage s = _series[id];
        s.asset = p.asset;
        s.oracle = p.oracle;
        s.specHash = p.specHash;
        s.state = State.Auction;
        s.auctionEnd = uint64(block.timestamp) + p.auctionDuration;
        s.coverageDuration = p.coverageDuration;
        s.observation = p.observation;
        s.threshold = p.threshold;
        s.floor = p.floor;
        s.maxPayout = total;
        s.sizes = p.sizes;
        emit SeriesCreated(id, msg.sender, p.specHash, address(p.asset), address(p.oracle), total, s.auctionEnd);
    }

    // ───────────────────────────── underwriting auction ─────────────────────────────
    function submitQuote(uint256 id, uint8 tranche, uint128 capacity, uint16 rateBps)
        external
        nonReentrant
        returns (uint256 idx)
    {
        Series storage s = _series[id];
        if (s.state != State.Auction || block.timestamp >= s.auctionEnd) revert WrongState();
        if (tranche > 2 || capacity == 0 || rateBps > MAX_RATE_BPS || s.sizes[tranche] == 0) revert BadParams();
        Quote[] storage q = _quotes[id][tranche];
        if (q.length >= MAX_QUOTES) revert TooManyQuotes();
        _pull(s.asset, msg.sender, capacity);
        idx = q.length;
        q.push(Quote(msg.sender, capacity, 0, rateBps, false));
        emit QuoteSubmitted(id, tranche, idx, msg.sender, capacity, rateBps);
    }

    /// @notice Finalize the auction. Callers (keepers) supply, per tranche, ALL quote indices sorted by
    ///         (rate asc, index asc). The contract verifies the permutation and fills cheapest-first at a
    ///         uniform clearing price equal to the marginal accepted rate.
    function finalize(uint256 id, uint32[] calldata junior, uint32[] calldata mezz, uint32[] calldata senior)
        external
        nonReentrant
    {
        Series storage s = _series[id];
        if (s.state != State.Auction || block.timestamp < s.auctionEnd) revert WrongState();
        (bool f0, uint16 r0) = _clear(id, 0, junior, s.sizes[0]);
        (bool f1, uint16 r1) = _clear(id, 1, mezz, s.sizes[1]);
        (bool f2, uint16 r2) = _clear(id, 2, senior, s.sizes[2]);
        if (!(f0 && f1 && f2)) {
            s.state = State.Cancelled;
            emit SeriesCancelled(id);
            return;
        }
        s.rates = [uint256(r0), uint256(r1), uint256(r2)];
        s.state = State.Active;
        s.start = uint64(block.timestamp);
        s.end = uint64(block.timestamp) + s.coverageDuration;
        emit AuctionFinalized(id, r0, r1, r2, s.start, s.end);
    }

    function _clear(uint256 id, uint256 t, uint32[] calldata order, uint256 size)
        internal
        returns (bool full, uint16 rate)
    {
        Quote[] storage q = _quotes[id][t];
        if (order.length != q.length) revert BadOrdering();
        uint256 remaining = size;
        uint16 prevRate = 0;
        uint32 prevIdx = 0;
        for (uint256 i = 0; i < order.length; i++) {
            uint32 idx = order[i];
            if (idx >= q.length) revert BadOrdering();
            uint16 r = q[idx].rateBps;
            if (i > 0 && !(r > prevRate || (r == prevRate && idx > prevIdx))) revert BadOrdering();
            prevRate = r;
            prevIdx = idx;
            if (remaining > 0) {
                uint256 take = q[idx].capacity < remaining ? q[idx].capacity : remaining;
                q[idx].filled = uint128(take);
                remaining -= take;
                rate = r; // marginal rate so far
            }
        }
        full = remaining == 0;
    }

    /// @notice Liveness escape hatch: if nobody finalizes, anyone can cancel so capital is never trapped.
    function cancelStale(uint256 id) external {
        Series storage s = _series[id];
        if (s.state != State.Auction || block.timestamp < uint256(s.auctionEnd) + STALE_AFTER) revert WrongState();
        s.state = State.Cancelled;
        emit SeriesCancelled(id);
    }

    /// @notice Underwriter collects tranche tokens for the filled part and a refund for any unfilled part.
    function claimPosition(uint256 id, uint8 tranche, uint256 idx) external nonReentrant {
        Series storage s = _series[id];
        if (s.state == State.Auction || s.state == State.None) revert WrongState();
        Quote storage q = _quotes[id][tranche][idx];
        if (q.underwriter != msg.sender) revert NotUnderwriter();
        if (q.claimed) revert AlreadyClaimed();
        q.claimed = true;
        uint256 filled = s.state == State.Cancelled ? 0 : q.filled;
        uint256 refund = q.capacity - filled;
        if (filled > 0) _mint(msg.sender, tokenId(id, tranche + 1), filled, "");
        if (refund > 0) s.asset.safeTransfer(msg.sender, refund);
        emit PositionClaimed(id, tranche, idx, filled, refund);
    }

    // ───────────────────────────── protection buyers ─────────────────────────────
    function quotePremium(uint256 id, uint256 coverage) public view returns (uint256) {
        Series storage s = _series[id];
        uint256 w = s.rates[0] * s.sizes[0] + s.rates[1] * s.sizes[1] + s.rates[2] * s.sizes[2];
        uint256 remainingTime = s.end > block.timestamp ? s.end - block.timestamp : 0;
        uint256 annual = Math.mulDiv(coverage, w, s.maxPayout * 1e4, Math.Rounding.Ceil);
        return Math.mulDiv(annual, remainingTime, YEAR, Math.Rounding.Ceil);
    }

    function buyProtection(uint256 id, uint256 coverage, uint256 maxPremium) external nonReentrant returns (uint256 premium) {
        Series storage s = _series[id];
        if (s.state != State.Active || block.timestamp < s.start || block.timestamp >= s.end) revert WrongState();
        // adverse-selection guard: no new cover while a breach is being observed or the oracle is breached/invalid
        (bool ok, uint256 ratio) = s.oracle.read();
        if (!ok || ratio < s.threshold || s.breachSince != 0) revert BreachInProgress();
        if (coverage == 0 || coverage > s.maxPayout - s.coverageSold) revert Exhausted();
        premium = quotePremium(id, coverage);
        if (premium > maxPremium) revert Slippage();
        _pull(s.asset, msg.sender, premium);
        s.premiumPool += premium;
        s.coverageSold += coverage;
        _mint(msg.sender, tokenId(id, 0), coverage, "");
        emit ProtectionBought(id, msg.sender, coverage, premium);
    }

    // ───────────────────────────── resolution ─────────────────────────────
    /// @notice Permissionless keeper hook. Starts the breach clock, clears it on recovery, or triggers payout
    ///         once the breach has persisted for `observation` seconds. Reverts if the oracle is invalid
    ///         (bad data can neither start, clear nor trigger a breach).
    function poke(uint256 id) external nonReentrant {
        Series storage s = _series[id];
        if (s.state != State.Active || block.timestamp < s.start || block.timestamp >= s.end) revert WrongState();
        (bool ok, uint256 ratio) = s.oracle.read();
        if (!ok) revert OracleNotReady();
        if (ratio >= s.threshold) {
            if (s.breachSince != 0) {
                s.breachSince = 0;
                emit BreachCleared(id, ratio);
            }
            return;
        }
        if (s.breachSince == 0) {
            s.breachSince = uint64(block.timestamp);
            emit BreachObserved(id, s.breachSince, ratio);
            if (s.observation == 0) _settle(id, s, _severity(s, ratio));
            return;
        }
        if (block.timestamp >= uint256(s.breachSince) + s.observation) _settle(id, s, _severity(s, ratio));
    }

    /// @notice Expire an un-triggered series after its end.
    function expire(uint256 id) external nonReentrant {
        Series storage s = _series[id];
        if (s.state != State.Active) revert WrongState();
        if (block.timestamp < s.end) revert NotExpired();
        _settle(id, s, 0);
    }

    function _severity(Series storage s, uint256 ratio) internal view returns (uint256) {
        if (ratio <= s.floor) return 1e18;
        return Math.mulDiv(s.threshold - ratio, 1e18, s.threshold - s.floor);
    }

    function _settle(uint256 id, Series storage s, uint256 severity) internal {
        s.state = State.Settled;
        s.severity = severity;
        uint256 loss = Math.mulDiv(s.coverageSold, severity, 1e18);
        s.payoutTotal = loss;

        uint256 fee = (s.premiumPool * protocolFeeBps) / 1e4;
        accruedFees[address(s.asset)] += fee;
        uint256 net = s.premiumPool - fee;
        uint256 w = s.rates[0] * s.sizes[0] + s.rates[1] * s.sizes[1] + s.rates[2] * s.sizes[2];

        uint256 rem = loss;
        for (uint256 t = 0; t < 3; t++) {
            uint256 lt = rem < s.sizes[t] ? rem : s.sizes[t];
            rem -= lt;
            uint256 share = w == 0 ? 0 : Math.mulDiv(net, s.rates[t] * s.sizes[t], w);
            s.redeemable[t] = s.sizes[t] - lt + share;
        }
        emit SeriesSettled(id, severity, loss);
    }

    // ───────────────────────────── redemption ─────────────────────────────
    function claimPayout(uint256 id, uint256 tokens) external nonReentrant returns (uint256 paid) {
        Series storage s = _series[id];
        if (s.state != State.Settled) revert WrongState();
        _burn(msg.sender, tokenId(id, 0), tokens);
        paid = Math.mulDiv(tokens, s.payoutTotal, s.coverageSold);
        if (paid > 0) s.asset.safeTransfer(msg.sender, paid);
        emit PayoutClaimed(id, msg.sender, tokens, paid);
    }

    function redeemTranche(uint256 id, uint8 tranche, uint256 tokens) external nonReentrant returns (uint256 paid) {
        Series storage s = _series[id];
        if (s.state != State.Settled || tranche > 2) revert WrongState();
        _burn(msg.sender, tokenId(id, tranche + 1), tokens);
        paid = Math.mulDiv(tokens, s.redeemable[tranche], s.sizes[tranche]);
        if (paid > 0) s.asset.safeTransfer(msg.sender, paid);
        emit TrancheRedeemed(id, tranche, msg.sender, tokens, paid);
    }

    function collectFees(address asset) external nonReentrant {
        uint256 amt = accruedFees[asset];
        accruedFees[asset] = 0;
        if (amt > 0) IERC20(asset).safeTransfer(feeRecipient, amt);
    }

    // ───────────────────────────── views ─────────────────────────────
    function getSeries(uint256 id) external view returns (Series memory) {
        return _series[id];
    }

    function quotesLength(uint256 id, uint8 tranche) external view returns (uint256) {
        return _quotes[id][tranche].length;
    }

    function getQuote(uint256 id, uint8 tranche, uint256 idx) external view returns (Quote memory) {
        return _quotes[id][tranche][idx];
    }

    // ───────────────────────────── internals ─────────────────────────────
    function _pull(IERC20 token, address from, uint256 amount) internal {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        if (token.balanceOf(address(this)) - before != amount) revert FeeOnTransfer();
    }
}
