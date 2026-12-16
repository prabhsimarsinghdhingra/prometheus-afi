// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title NettingSettlement (engine 09, on-chain multilateral netting)
/// @notice Parties pre-fund balances. Anyone submits a batch of payer-signed obligations in ONE token; the contract
///         verifies every signature, computes net positions on-chain, requires only NET debtors to be funded, and applies
///         the net transfers atomically. Gross obligations that offset each other never need liquidity. No admin, no trusted netter.
contract NettingSettlement is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Obligation { address payer; address payee; address token; uint256 amount; uint256 nonce; uint64 deadline; }

    bytes32 private constant TYPEHASH =
        keccak256("Obligation(address payer,address payee,address token,uint256 amount,uint256 nonce,uint64 deadline)");
    uint256 public constant MAX_BATCH = 64;

    mapping(address => mapping(address => uint256)) public balance;  // token => party => balance
    mapping(address => mapping(uint256 => bool)) public nonceUsed;   // payer => nonce

    event Deposited(address indexed token, address indexed party, uint256 amount);
    event Withdrawn(address indexed token, address indexed party, uint256 amount);
    event BatchSettled(address indexed token, uint256 obligations, uint256 gross, uint256 net);

    error BadBatch(); error Expired(); error NonceUsed(); error BadSignature(); error InsufficientNet(address party); error FeeOnTransfer(); error Insufficient();

    constructor() EIP712("PrometheusNetting", "1") {}

    function deposit(IERC20 token, uint256 amount) external nonReentrant {
        uint256 b = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        if (token.balanceOf(address(this)) - b != amount) revert FeeOnTransfer();
        balance[address(token)][msg.sender] += amount;
        emit Deposited(address(token), msg.sender, amount);
    }

    function withdraw(IERC20 token, uint256 amount) external nonReentrant {
        if (balance[address(token)][msg.sender] < amount) revert Insufficient();
        balance[address(token)][msg.sender] -= amount;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(address(token), msg.sender, amount);
    }

    function hashObligation(Obligation calldata o) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(TYPEHASH, o.payer, o.payee, o.token, o.amount, o.nonce, o.deadline)));
    }

    function settle(Obligation[] calldata obs, bytes[] calldata sigs) external nonReentrant {
        uint256 n = obs.length;
        if (n == 0 || n > MAX_BATCH || sigs.length != n) revert BadBatch();
        address token = obs[0].token;
        address[] memory parties = new address[](2 * n);
        int256[] memory delta = new int256[](2 * n);
        uint256 count = 0; uint256 gross = 0;
        for (uint256 i = 0; i < n; i++) {
            Obligation calldata o = obs[i];
            if (o.token != token || o.payer == o.payee || o.amount == 0) revert BadBatch();
            if (block.timestamp > o.deadline) revert Expired();
            if (nonceUsed[o.payer][o.nonce]) revert NonceUsed();
            if (!SignatureChecker.isValidSignatureNow(o.payer, hashObligation(o), sigs[i])) revert BadSignature();
            nonceUsed[o.payer][o.nonce] = true;
            gross += o.amount;
            (count,) = _add(parties, delta, count, o.payer, -int256(o.amount));
            (count,) = _add(parties, delta, count, o.payee, int256(o.amount));
        }
        uint256 net = 0;
        for (uint256 i = 0; i < count; i++) {
            if (delta[i] < 0) {
                if (balance[token][parties[i]] < uint256(-delta[i])) revert InsufficientNet(parties[i]);
                balance[token][parties[i]] -= uint256(-delta[i]);
            }
        }
        for (uint256 i = 0; i < count; i++) {
            if (delta[i] > 0) { balance[token][parties[i]] += uint256(delta[i]); net += uint256(delta[i]); }
        }
        emit BatchSettled(token, n, gross, net);
    }

    function _add(address[] memory parties, int256[] memory delta, uint256 count, address who, int256 d)
        private pure returns (uint256, uint256)
    {
        for (uint256 i = 0; i < count; i++) {
            if (parties[i] == who) { delta[i] += d; return (count, i); }
        }
        parties[count] = who; delta[count] = d;
        return (count + 1, count);
    }
}
