// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {
    IOriginSettler, IDestinationSettler, GaslessCrossChainOrder, OnchainCrossChainOrder,
    ResolvedCrossChainOrder, Output, FillInstruction
} from "../interfaces/IERC7683.sol";
import {IMessenger, IMessageReceiver} from "../interfaces/IMessenger.sol";

/// @title IntentSettler
/// @notice ERC-7683-style origin + destination settler for cross-chain asset transfers.
///         The SAME contract is deployed on every chain. Flow:
///           1. User locks `inputToken` on the origin chain (open / openFor with EIP-712 signature, no registration).
///           2. Any solver pays `outputToken` to the recipient on the destination chain (fill) using its own inventory.
///           3. The destination settler messages the origin settler through the configured messenger adapter.
///           4. Origin releases the escrow (minus protocol fee) to the solver. If never filled, user refunds.
///         No bridge custody: users are never exposed to a pooled bridge, only to the messaging layer's finality.
///         Trust bootstrap: the deployer registers remote settlers once, then calls lock(); afterwards nothing is admin-controlled.
contract IntentSettler is IOriginSettler, IDestinationSettler, IMessageReceiver, EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct TransferIntent {
        address inputToken;
        uint256 inputAmount;
        address outputToken;
        uint256 outputAmount; // minimum the recipient must receive
        address recipient;
        uint256 destinationChainId;
    }

    struct FillData {
        address user;
        uint256 nonce;
        uint256 originChainId;
        address originSettler;
        TransferIntent intent;
        uint32 fillDeadline;
    }

    enum Status { None, Open, Settled, Refunded }

    struct OrderState {
        Status status;
        address user;
        address inputToken;
        uint256 inputAmount;
        uint64 refundAfter;
        uint256 dstChainId;
    }

    bytes32 public constant TRANSFER_INTENT_TYPE = keccak256(
        "TransferIntent(address inputToken,uint256 inputAmount,address outputToken,uint256 outputAmount,address recipient,uint256 destinationChainId)"
    );
    bytes32 private constant GASLESS_TYPEHASH = keccak256(
        "GaslessOrder(address originSettler,address user,uint256 nonce,uint256 originChainId,uint32 openDeadline,uint32 fillDeadline,bytes32 orderDataType,bytes32 orderDataHash)"
    );

    IMessenger public immutable messenger;
    address public immutable feeRecipient;
    uint16 public immutable protocolFeeBps; // taken from the input amount at settlement
    uint32 public immutable refundGrace; // seconds after fillDeadline before a user may refund (covers message latency)
    uint256 public immutable localChainId; // 0 in constructor => block.chainid (override is for multi-chain tests only)
    address public immutable deployer;

    bool public locked;
    mapping(uint256 => address) public remoteSettler;
    mapping(address => uint256) public nonces;
    mapping(bytes32 => OrderState) public orders;
    mapping(bytes32 => address) public filledBy;
    mapping(address => uint256) public accruedFees;

    event Filled(bytes32 indexed orderId, address indexed solver, address indexed recipient, uint256 amount);
    event Settled(bytes32 indexed orderId, address indexed solver, uint256 paid, uint256 fee);
    event Refunded(bytes32 indexed orderId, address indexed user, uint256 amount);
    event RemoteConfigured(uint256 indexed chainId, address settler);
    event Locked();

    error BadParams();
    error NotDeployer();
    error IsLocked();
    error BadOrder();
    error Expired();
    error AlreadyFilled();
    error NotMessenger();
    error UntrustedRemote();
    error NotRefundable();
    error FeeOnTransfer();
    error BadSignature();

    constructor(IMessenger messenger_, address feeRecipient_, uint16 feeBps_, uint32 grace_, uint256 chainIdOverride)
        EIP712("PrometheusIntentSettler", "1")
    {
        if (address(messenger_) == address(0) || feeRecipient_ == address(0) || feeBps_ > 500 || grace_ == 0) revert BadParams();
        messenger = messenger_;
        feeRecipient = feeRecipient_;
        protocolFeeBps = feeBps_;
        refundGrace = grace_;
        localChainId = chainIdOverride == 0 ? block.chainid : chainIdOverride;
        deployer = msg.sender;
    }

    // ── one-time trust bootstrap ──
    function configureRemote(uint256 chainId, address settler) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (locked) revert IsLocked();
        if (chainId == localChainId || settler == address(0)) revert BadParams();
        remoteSettler[chainId] = settler;
        emit RemoteConfigured(chainId, settler);
    }

    function lock() external {
        if (msg.sender != deployer) revert NotDeployer();
        locked = true;
        emit Locked();
    }

    // ───────────────────────── origin side ─────────────────────────
    function open(OnchainCrossChainOrder calldata order) external nonReentrant {
        if (order.orderDataType != TRANSFER_INTENT_TYPE) revert BadOrder();
        TransferIntent memory ti = abi.decode(order.orderData, (TransferIntent));
        _open(msg.sender, nonces[msg.sender]++, ti, order.fillDeadline);
    }

    function openFor(GaslessCrossChainOrder calldata order, bytes calldata signature, bytes calldata) external nonReentrant {
        if (
            order.originSettler != address(this) || order.originChainId != localChainId
                || order.orderDataType != TRANSFER_INTENT_TYPE
        ) revert BadOrder();
        if (block.timestamp > order.openDeadline) revert Expired();
        if (order.nonce != nonces[order.user]) revert BadOrder();
        bytes32 digest = _hashTypedDataV4(
            keccak256(
                abi.encode(
                    GASLESS_TYPEHASH, order.originSettler, order.user, order.nonce, order.originChainId,
                    order.openDeadline, order.fillDeadline, order.orderDataType, keccak256(order.orderData)
                )
            )
        );
        if (!SignatureChecker.isValidSignatureNow(order.user, digest, signature)) revert BadSignature();
        nonces[order.user]++;
        _open(order.user, order.nonce, abi.decode(order.orderData, (TransferIntent)), order.fillDeadline);
    }

    function _open(address user, uint256 nonce, TransferIntent memory ti, uint32 fillDeadline) internal {
        if (
            ti.inputAmount == 0 || ti.outputAmount == 0 || ti.recipient == address(0) || ti.destinationChainId == localChainId
                || remoteSettler[ti.destinationChainId] == address(0) || fillDeadline <= block.timestamp
                || fillDeadline > block.timestamp + 30 days
        ) revert BadOrder();
        FillData memory fd = FillData(user, nonce, localChainId, address(this), ti, fillDeadline);
        bytes memory originData = abi.encode(fd);
        bytes32 orderId = keccak256(originData);
        if (orders[orderId].status != Status.None) revert BadOrder();

        uint256 before = IERC20(ti.inputToken).balanceOf(address(this));
        IERC20(ti.inputToken).safeTransferFrom(user, address(this), ti.inputAmount);
        if (IERC20(ti.inputToken).balanceOf(address(this)) - before != ti.inputAmount) revert FeeOnTransfer();

        orders[orderId] = OrderState(
            Status.Open, user, ti.inputToken, ti.inputAmount, uint64(fillDeadline) + refundGrace, ti.destinationChainId
        );
        emit Open(orderId, _resolved(fd, orderId, originData));
    }

    function _resolved(FillData memory fd, bytes32 orderId, bytes memory originData)
        internal
        view
        returns (ResolvedCrossChainOrder memory r)
    {
        TransferIntent memory ti = fd.intent;
        r.user = fd.user;
        r.originChainId = localChainId;
        r.openDeadline = uint32(block.timestamp);
        r.fillDeadline = fd.fillDeadline;
        r.orderId = orderId;
        r.maxSpent = new Output[](1);
        r.maxSpent[0] = Output(_b32(ti.outputToken), ti.outputAmount, _b32(ti.recipient), ti.destinationChainId);
        r.minReceived = new Output[](1);
        r.minReceived[0] = Output(
            _b32(ti.inputToken), ti.inputAmount - (ti.inputAmount * protocolFeeBps) / 1e4, bytes32(0), localChainId
        );
        r.fillInstructions = new FillInstruction[](1);
        r.fillInstructions[0] =
            FillInstruction(uint64(ti.destinationChainId), _b32(remoteSettler[ti.destinationChainId]), originData);
    }

    function resolve(OnchainCrossChainOrder calldata order) external view returns (ResolvedCrossChainOrder memory) {
        if (order.orderDataType != TRANSFER_INTENT_TYPE) revert BadOrder();
        TransferIntent memory ti = abi.decode(order.orderData, (TransferIntent));
        FillData memory fd = FillData(msg.sender, nonces[msg.sender], localChainId, address(this), ti, order.fillDeadline);
        bytes memory originData = abi.encode(fd);
        return _resolved(fd, keccak256(originData), originData);
    }

    function resolveFor(GaslessCrossChainOrder calldata order, bytes calldata) external view returns (ResolvedCrossChainOrder memory) {
        TransferIntent memory ti = abi.decode(order.orderData, (TransferIntent));
        FillData memory fd = FillData(order.user, order.nonce, localChainId, address(this), ti, order.fillDeadline);
        bytes memory originData = abi.encode(fd);
        return _resolved(fd, keccak256(originData), originData);
    }

    /// @notice Origin-side completion, called by the messenger after the destination fill.
    function onMessage(uint256 srcChainId, address srcSender, bytes calldata payload) external nonReentrant {
        if (msg.sender != address(messenger)) revert NotMessenger();
        if (remoteSettler[srcChainId] == address(0) || remoteSettler[srcChainId] != srcSender) revert UntrustedRemote();
        (bytes32 orderId, address solverRecipient) = abi.decode(payload, (bytes32, address));
        OrderState storage o = orders[orderId];
        if (o.status != Status.Open || o.dstChainId != srcChainId) revert BadOrder();
        o.status = Status.Settled;
        uint256 fee = (o.inputAmount * protocolFeeBps) / 1e4;
        accruedFees[o.inputToken] += fee;
        IERC20(o.inputToken).safeTransfer(solverRecipient, o.inputAmount - fee);
        emit Settled(orderId, solverRecipient, o.inputAmount - fee, fee);
    }

    function refund(bytes32 orderId) external nonReentrant {
        OrderState storage o = orders[orderId];
        if (o.status != Status.Open || block.timestamp <= o.refundAfter) revert NotRefundable();
        o.status = Status.Refunded;
        IERC20(o.inputToken).safeTransfer(o.user, o.inputAmount);
        emit Refunded(orderId, o.user, o.inputAmount);
    }

    function collectFees(address token) external nonReentrant {
        uint256 a = accruedFees[token];
        accruedFees[token] = 0;
        if (a > 0) IERC20(token).safeTransfer(feeRecipient, a);
    }

    // ───────────────────────── destination side ─────────────────────────
    /// @param fillerData abi.encode(address originRecipient): where the solver wants its payment on the origin chain.
    /// @dev payable: msg.value pays the messaging fee (see quoteFill). Deviation from the bare ERC-7683 signature.
    function fill(bytes32 orderId, bytes calldata originData, bytes calldata fillerData) external payable nonReentrant {
        if (keccak256(originData) != orderId) revert BadOrder();
        FillData memory fd = abi.decode(originData, (FillData));
        TransferIntent memory ti = fd.intent;
        if (ti.destinationChainId != localChainId) revert BadOrder();
        if (remoteSettler[fd.originChainId] == address(0) || remoteSettler[fd.originChainId] != fd.originSettler) revert UntrustedRemote();
        if (block.timestamp > fd.fillDeadline) revert Expired();
        if (filledBy[orderId] != address(0)) revert AlreadyFilled();
        address originRecipient = abi.decode(fillerData, (address));
        if (originRecipient == address(0)) revert BadParams();
        filledBy[orderId] = msg.sender;

        IERC20 out = IERC20(ti.outputToken);
        uint256 before = out.balanceOf(ti.recipient);
        out.safeTransferFrom(msg.sender, ti.recipient, ti.outputAmount);
        if (out.balanceOf(ti.recipient) - before != ti.outputAmount) revert FeeOnTransfer();
        emit Filled(orderId, msg.sender, ti.recipient, ti.outputAmount);

        messenger.send{value: msg.value}(fd.originChainId, fd.originSettler, abi.encode(orderId, originRecipient), msg.sender);
    }

    function quoteFill(uint256 originChainId) external view returns (uint256) {
        return messenger.quote(originChainId, abi.encode(bytes32(0), address(0)));
    }

    function _b32(address a) private pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }
}
