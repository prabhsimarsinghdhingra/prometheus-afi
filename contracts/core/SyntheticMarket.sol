// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IOracle} from "../interfaces/IOracle.sol";

/// @title SyntheticMarket (engine 06)
/// @notice Fully-collateralised cash-settled range contracts on any oracle-measurable variable
///         (funding rate, utilisation, gas, yield, ratio ...). Anyone mints a LONG+SHORT pair for 1 unit of collateral;
///         at expiry LONG pays clamp((v-lo)/(hi-lo),0,1) and SHORT the remainder. Sides trade freely as ERC-1155.
///         This is deliberately separate from PrometheusMarket (indemnity-style protection): different legal/margin treatment.
contract SyntheticMarket is ERC1155, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Spec { IERC20 asset; IOracle oracle; uint256 lo; uint256 hi; uint64 expiry; bool settled; uint256 fraction; uint256 pot; }

    uint256 public constant FALLBACK_AFTER = 7 days;
    address public immutable feeRecipient;
    uint16 public immutable feeBps;
    uint256 public count;
    mapping(uint256 => Spec) private _specs;
    mapping(address => uint256) public accruedFees;

    event Created(uint256 indexed id, address asset, address oracle, uint256 lo, uint256 hi, uint64 expiry);
    event PairMinted(uint256 indexed id, address indexed to, uint256 amount, uint256 fee);
    event PairRedeemed(uint256 indexed id, address indexed from, uint256 amount);
    event Settled(uint256 indexed id, uint256 value, uint256 fraction);
    event Redeemed(uint256 indexed id, address indexed holder, bool long, uint256 tokens, uint256 paid);

    error BadParams(); error WrongState(); error OracleNotReady(); error FeeOnTransfer();

    constructor(address feeRecipient_, uint16 feeBps_) ERC1155("") {
        if (feeRecipient_ == address(0) || feeBps_ > 500) revert BadParams();
        feeRecipient = feeRecipient_; feeBps = feeBps_;
    }

    function longId(uint256 id) public pure returns (uint256) { return id * 2; }
    function shortId(uint256 id) public pure returns (uint256) { return id * 2 + 1; }

    function create(IERC20 asset, IOracle oracle, uint256 lo, uint256 hi, uint64 expiry) external returns (uint256 id) {
        if (hi <= lo || expiry <= block.timestamp || address(asset) == address(0)) revert BadParams();
        (bool ok,) = oracle.read();
        if (!ok) revert OracleNotReady();
        id = ++count;
        _specs[id] = Spec(asset, oracle, lo, hi, expiry, false, 0, 0);
        emit Created(id, address(asset), address(oracle), lo, hi, expiry);
    }

    function mintPair(uint256 id, uint256 amount) external nonReentrant {
        Spec storage s = _specs[id];
        if (s.expiry == 0 || block.timestamp >= s.expiry) revert WrongState();
        uint256 b = s.asset.balanceOf(address(this));
        s.asset.safeTransferFrom(msg.sender, address(this), amount);
        if (s.asset.balanceOf(address(this)) - b != amount) revert FeeOnTransfer();
        uint256 fee = (amount * feeBps) / 1e4;
        accruedFees[address(s.asset)] += fee;
        uint256 net = amount - fee;
        s.pot += net;
        _mint(msg.sender, longId(id), net, "");
        _mint(msg.sender, shortId(id), net, "");
        emit PairMinted(id, msg.sender, net, fee);
    }

    function redeemPair(uint256 id, uint256 amount) external nonReentrant {
        Spec storage s = _specs[id];
        if (s.settled || s.expiry == 0) revert WrongState();
        _burn(msg.sender, longId(id), amount);
        _burn(msg.sender, shortId(id), amount);
        s.pot -= amount;
        s.asset.safeTransfer(msg.sender, amount);
        emit PairRedeemed(id, msg.sender, amount);
    }

    function settle(uint256 id) external {
        Spec storage s = _specs[id];
        if (s.settled || s.expiry == 0 || block.timestamp < s.expiry) revert WrongState();
        (bool ok, uint256 v) = s.oracle.read();
        if (!ok) revert OracleNotReady();
        s.settled = true;
        s.fraction = v <= s.lo ? 0 : v >= s.hi ? 1e18 : Math.mulDiv(v - s.lo, 1e18, s.hi - s.lo);
        emit Settled(id, v, s.fraction);
    }

    /// @notice Liveness: if the oracle stays invalid for 7 days after expiry, settle neutrally at 50/50.
    function settleFallback(uint256 id) external {
        Spec storage s = _specs[id];
        if (s.settled || s.expiry == 0 || block.timestamp < uint256(s.expiry) + FALLBACK_AFTER) revert WrongState();
        s.settled = true; s.fraction = 5e17;
        emit Settled(id, 0, s.fraction);
    }

    function redeem(uint256 id, bool long, uint256 tokens) external nonReentrant returns (uint256 paid) {
        Spec storage s = _specs[id];
        if (!s.settled) revert WrongState();
        _burn(msg.sender, long ? longId(id) : shortId(id), tokens);
        paid = Math.mulDiv(tokens, long ? s.fraction : 1e18 - s.fraction, 1e18);
        if (paid > 0) s.asset.safeTransfer(msg.sender, paid);
        emit Redeemed(id, msg.sender, long, tokens, paid);
    }

    function collectFees(address asset) external nonReentrant {
        uint256 a = accruedFees[asset]; accruedFees[asset] = 0;
        if (a > 0) IERC20(asset).safeTransfer(feeRecipient, a);
    }

    function spec(uint256 id) external view returns (Spec memory) { return _specs[id]; }
}
