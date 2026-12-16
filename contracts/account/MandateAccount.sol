// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IMandatePolicy} from "../interfaces/IMandatePolicy.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";

/// @title MandateAccount
/// @notice A constrained smart account for autonomous agents. The owner keeps custody and sets a mandate:
///         expiry, per-approval and daily spend limits, allowed (target, selector) pairs and allowed spenders.
///         AI reasoning stays off-chain; what an agent can actually DO on-chain is bounded here deterministically.
///         The agent can never call token transfer/approve primitives directly, only `approveToken` within limits.
contract MandateAccount is ERC1155Holder {
    using SafeERC20 for IERC20;

    struct Mandate {
        uint64 expiry;
        uint128 perTxLimit;
        uint128 dailyLimit;
        uint128 spentToday;
        uint64 dayStart;
    }

    address public immutable owner;
    bool public paused;
    address public policy; // optional portfolio-level policy (e.g. ExposureLimitPolicy)
    mapping(address => Mandate) public mandates;
    mapping(address => mapping(address => mapping(bytes4 => bool))) public allowedCall; // agent => target => selector
    mapping(address => mapping(address => bool)) public allowedSpender; // agent => spender

    event MandateSet(address indexed agent, uint64 expiry, uint128 perTxLimit, uint128 dailyLimit);
    event AgentRevoked(address indexed agent);
    event Executed(address indexed agent, address indexed target, bytes4 selector);
    event Approved(address indexed agent, address indexed token, address indexed spender, uint256 amount);

    error NotOwner();
    error NotAuthorized();
    error Forbidden();
    error LimitExceeded();

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }

    constructor(address owner_) { owner = owner_; }
    receive() external payable {}

    // ── owner controls ──
    function setMandate(address agent, uint64 expiry, uint128 perTxLimit, uint128 dailyLimit) external onlyOwner {
        mandates[agent] = Mandate(expiry, perTxLimit, dailyLimit, 0, uint64(block.timestamp));
        emit MandateSet(agent, expiry, perTxLimit, dailyLimit);
    }
    function allowCall(address agent, address target, bytes4 selector, bool ok) external onlyOwner { allowedCall[agent][target][selector] = ok; }
    function allowSpender(address agent, address spender, bool ok) external onlyOwner { allowedSpender[agent][spender] = ok; }
    function revokeAgent(address agent) external onlyOwner { mandates[agent].expiry = 0; emit AgentRevoked(agent); }
    function setPaused(bool p) external onlyOwner { paused = p; }
    function setPolicy(address p) external onlyOwner { policy = p; }
    function withdraw(IERC20 token, address to, uint256 amount) external onlyOwner { token.safeTransfer(to, amount); }
    function ownerExecute(address target, bytes calldata data, uint256 value) external onlyOwner returns (bytes memory) {
        return _call(target, data, value);
    }

    // ── agent actions ──
    function execute(address target, bytes calldata data) external returns (bytes memory ret) {
        _checkAgent();
        if (target == address(this) || data.length < 4) revert Forbidden();
        bytes4 sel = bytes4(data[:4]);
        if (_forbidden(sel) || !allowedCall[msg.sender][target][sel]) revert NotAuthorized();
        if (policy != address(0) && !IMandatePolicy(policy).validate(msg.sender, target, data)) revert NotAuthorized();
        ret = _callNoValue(target, data);
        emit Executed(msg.sender, target, sel);
    }

    function approveToken(IERC20 token, address spender, uint256 amount) external {
        _checkAgent();
        Mandate storage m = mandates[msg.sender];
        if (!allowedSpender[msg.sender][spender]) revert NotAuthorized();
        if (amount > m.perTxLimit) revert LimitExceeded();
        if (block.timestamp >= m.dayStart + 1 days) { m.dayStart = uint64(block.timestamp); m.spentToday = 0; }
        if (uint256(m.spentToday) + amount > m.dailyLimit) revert LimitExceeded();
        m.spentToday += uint128(amount);
        token.forceApprove(spender, amount);
        emit Approved(msg.sender, address(token), spender, amount);
    }

    // ── internals ──
    function _checkAgent() internal view {
        if (paused || mandates[msg.sender].expiry <= block.timestamp) revert NotAuthorized();
    }

    /// @dev Agent path: never forwards ETH (value is hard-wired to zero).
    function _callNoValue(address target, bytes memory data) internal returns (bytes memory ret) {
        bool ok;
        (ok, ret) = target.call(data);
        if (!ok) {
            assembly { revert(add(ret, 32), mload(ret)) }
        }
    }

    /// @dev Owner path only.
    function _call(address target, bytes memory data, uint256 value) internal returns (bytes memory ret) {
        bool ok;
        (ok, ret) = target.call{value: value}(data);
        if (!ok) {
            assembly { revert(add(ret, 32), mload(ret)) }
        }
    }

    function _forbidden(bytes4 s) internal pure returns (bool) {
        return s == 0xa9059cbb /*transfer*/ || s == 0x095ea7b3 /*approve*/ || s == 0x23b872dd /*transferFrom*/
            || s == 0x39509351 /*increaseAllowance*/ || s == 0xa22cb465 /*setApprovalForAll*/
            || s == 0xf242432a /*1155 safeTransferFrom*/ || s == 0x2eb2c2d6 /*1155 batch*/
            || s == 0xd505accf /*permit*/ || s == 0x42842e0e || s == 0xb88d4fde /*721 transfers*/;
    }
}
