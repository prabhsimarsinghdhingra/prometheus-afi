// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title CollateralLedger (engine 07)
/// @notice Authoritative ownership + encumbrance records. Collateral can be pledged to at most the amount that is
///         free, so double pledging is impossible by construction. Only the pledgee can release or seize a pledge,
///         and only owners who opted in (setOperator) can have collateral pledged on their behalf.
///         Priority is the pledge id (earlier = senior). No admin.
contract CollateralLedger is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Pledge { address owner; address pledgee; address token; uint256 amount; bytes32 ref; bool active; }

    mapping(address => mapping(address => uint256)) public free;        // owner => token => unencumbered
    mapping(address => mapping(address => uint256)) public encumbered;  // owner => token => pledged
    mapping(address => mapping(address => bool)) public operator;       // owner => pledgee => may pledge for owner
    mapping(uint256 => Pledge) public pledges;
    uint256 public pledgeCount;

    event Deposited(address indexed owner, address indexed token, uint256 amount);
    event Withdrawn(address indexed owner, address indexed token, uint256 amount);
    event Pledged(uint256 indexed id, address indexed owner, address indexed pledgee, address token, uint256 amount, bytes32 ref);
    event Released(uint256 indexed id, uint256 amount);
    event Seized(uint256 indexed id, uint256 amount, address to);

    error Insufficient();
    error NotPledgee();
    error NotAuthorized();
    error Inactive();
    error FeeOnTransfer();

    function deposit(IERC20 token, uint256 amount) external nonReentrant {
        uint256 b = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        if (token.balanceOf(address(this)) - b != amount) revert FeeOnTransfer();
        free[msg.sender][address(token)] += amount;
        emit Deposited(msg.sender, address(token), amount);
    }

    function withdraw(IERC20 token, uint256 amount) external nonReentrant {
        if (free[msg.sender][address(token)] < amount) revert Insufficient();
        free[msg.sender][address(token)] -= amount;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, address(token), amount);
    }

    function setOperator(address pledgee, bool ok) external { operator[msg.sender][pledgee] = ok; }

    function pledge(address token, uint256 amount, address pledgee, bytes32 ref) external returns (uint256) {
        return _pledge(msg.sender, token, amount, pledgee, ref);
    }

    function pledgeFor(address owner, address token, uint256 amount, bytes32 ref) external returns (uint256) {
        if (!operator[owner][msg.sender]) revert NotAuthorized();
        return _pledge(owner, token, amount, msg.sender, ref);
    }

    function _pledge(address owner, address token, uint256 amount, address pledgee, bytes32 ref) internal returns (uint256 id) {
        if (amount == 0 || free[owner][token] < amount) revert Insufficient();
        free[owner][token] -= amount;
        encumbered[owner][token] += amount;
        id = ++pledgeCount;
        pledges[id] = Pledge(owner, pledgee, token, amount, ref, true);
        emit Pledged(id, owner, pledgee, token, amount, ref);
    }

    /// @notice Pledgee returns the (remaining) collateral to the owner's free balance.
    function release(uint256 id) external {
        Pledge storage p = pledges[id];
        if (!p.active) revert Inactive();
        if (msg.sender != p.pledgee) revert NotPledgee();
        p.active = false;
        encumbered[p.owner][p.token] -= p.amount;
        free[p.owner][p.token] += p.amount;
        emit Released(id, p.amount);
    }

    /// @notice Pledgee takes up to the pledged amount (enforcement). Remaining amount stays pledged until released.
    function seize(uint256 id, uint256 amount, address to) external nonReentrant {
        Pledge storage p = pledges[id];
        if (!p.active) revert Inactive();
        if (msg.sender != p.pledgee) revert NotPledgee();
        if (amount > p.amount) revert Insufficient();
        p.amount -= amount;
        encumbered[p.owner][p.token] -= amount;
        IERC20(p.token).safeTransfer(to, amount);
        emit Seized(id, amount, to);
    }
}
