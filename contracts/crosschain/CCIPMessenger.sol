// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IMessenger, IMessageReceiver} from "../interfaces/IMessenger.sol";

/// @dev Minimal CCIP ABI surface (struct layouts match Chainlink CCIP `Client`).
library CCIPClient {
    struct EVMTokenAmount { address token; uint256 amount; }
    struct EVM2AnyMessage {
        bytes receiver;
        bytes data;
        EVMTokenAmount[] tokenAmounts;
        address feeToken;   // NOTE: order matters for ABI encoding; matches Chainlink Client.EVM2AnyMessage exactly
        bytes extraArgs;
    }
    struct Any2EVMMessage {
        bytes32 messageId;
        uint64 sourceChainSelector;
        bytes sender;
        bytes data;
        EVMTokenAmount[] destTokenAmounts;
    }
}

interface ICCIPRouter {
    function getFee(uint64 destinationChainSelector, CCIPClient.EVM2AnyMessage calldata message) external view returns (uint256);
    function ccipSend(uint64 destinationChainSelector, CCIPClient.EVM2AnyMessage calldata message) external payable returns (bytes32);
}

interface IAny2EVMMessageReceiver {
    function ccipReceive(CCIPClient.Any2EVMMessage calldata message) external;
}

interface IERC165Min {
    function supportsInterface(bytes4) external view returns (bool);
}

/// @title CCIPMessenger
/// @notice Chainlink CCIP adapter for IntentSettler. Native-fee payment, no token transfers over CCIP
///         (liquidity moves through solver-fronted intents, not a pooled bridge).
///         Same one-shot bootstrap pattern as IntentSettler: configure chains, bind settler, lock.
contract CCIPMessenger is IMessenger, IAny2EVMMessageReceiver, IERC165Min {
    ICCIPRouter public immutable router;
    address public immutable deployer;
    bytes public extraArgs; // pre-encoded CCIP extraArgs (gas limit, finality...). Settable by the deployer ONLY until lock()

    address public settler;
    bool public locked;
    mapping(uint256 => uint64) public selectorOf;
    mapping(uint64 => uint256) public chainIdOf;
    mapping(uint256 => address) public remoteMessenger;

    error NotDeployer();
    error IsLocked();
    error NotSettler();
    error NotRouter();
    error UnknownRoute();
    error InsufficientFee();
    error BadSender();

    event ExtraArgsSet(bytes extraArgs);

    /// @param extraArgs_ pre-encoded extraArgs. CCIP 2.0 lanes: GenericExtraArgsV3 (see scripts/lib/ccip_args.js).
    ///        Chainlink recommends never hardcoding this: the format can change between CCIP versions.
    constructor(address router_, bytes memory extraArgs_) {
        router = ICCIPRouter(router_);
        extraArgs = extraArgs_;
        deployer = msg.sender;
    }

    function setExtraArgs(bytes calldata extraArgs_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (locked) revert IsLocked();
        extraArgs = extraArgs_;
        emit ExtraArgsSet(extraArgs_);
    }

    function configure(uint256 chainId, uint64 selector, address remote) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (locked) revert IsLocked();
        selectorOf[chainId] = selector;
        chainIdOf[selector] = chainId;
        remoteMessenger[chainId] = remote;
    }

    function bindSettler(address s) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (locked || settler != address(0)) revert IsLocked();
        settler = s;
    }

    function lock() external {
        if (msg.sender != deployer) revert NotDeployer();
        locked = true;
    }

    function _build(uint256 dstChainId, address srcSettler, address dstSettler, bytes memory payload)
        internal
        view
        returns (uint64 sel, CCIPClient.EVM2AnyMessage memory m)
    {
        sel = selectorOf[dstChainId];
        address remote = remoteMessenger[dstChainId];
        if (sel == 0 || remote == address(0)) revert UnknownRoute();
        m = CCIPClient.EVM2AnyMessage({
            receiver: abi.encode(remote),
            data: abi.encode(srcSettler, dstSettler, payload),
            tokenAmounts: new CCIPClient.EVMTokenAmount[](0),
            extraArgs: extraArgs,
            feeToken: address(0)
        });
    }

    function quote(uint256 dstChainId, bytes calldata payload) external view returns (uint256) {
        (uint64 sel, CCIPClient.EVM2AnyMessage memory m) = _build(dstChainId, settler, settler, payload);
        return router.getFee(sel, m);
    }

    function send(uint256 dstChainId, address dstSettler, bytes calldata payload, address refundTo)
        external
        payable
        returns (bytes32 id)
    {
        if (msg.sender != settler) revert NotSettler();
        (uint64 sel, CCIPClient.EVM2AnyMessage memory m) = _build(dstChainId, msg.sender, dstSettler, payload);
        uint256 fee = router.getFee(sel, m);
        if (msg.value < fee) revert InsufficientFee();
        id = router.ccipSend{value: fee}(sel, m);
        if (msg.value > fee) {
            (bool ok,) = refundTo.call{value: msg.value - fee}("");
            require(ok, "refund failed");
        }
    }

    function ccipReceive(CCIPClient.Any2EVMMessage calldata message) external {
        if (msg.sender != address(router)) revert NotRouter();
        uint256 chainId = chainIdOf[message.sourceChainSelector];
        if (chainId == 0 || abi.decode(message.sender, (address)) != remoteMessenger[chainId]) revert BadSender();
        (address srcSettler, address dstSettler, bytes memory payload) = abi.decode(message.data, (address, address, bytes));
        if (dstSettler != settler) revert BadSender();
        IMessageReceiver(settler).onMessage(chainId, srcSettler, payload);
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == type(IAny2EVMMessageReceiver).interfaceId || id == type(IERC165Min).interfaceId;
    }
}
