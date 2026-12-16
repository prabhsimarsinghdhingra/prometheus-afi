// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {CCIPClient, IAny2EVMMessageReceiver} from "../crosschain/CCIPMessenger.sol";

/// @notice TEST ONLY: two paired routers emulate CCIP delivery so the REAL CCIPMessenger code path (encoding, selectors,
///         router/sender authentication) is exercised end to end. It is not a model of CCIP's security or latency.
contract MockCCIPRouter {
    uint64 public immutable localSelector;
    MockCCIPRouter public peer;
    uint256 public fee = 0.0002 ether;
    uint256 private n;
    bytes public lastExtraArgs;
    error InvalidExtraArgsTag();
    constructor(uint64 sel) { localSelector = sel; }
    function setPeer(MockCCIPRouter p) external { require(address(peer) == address(0)); peer = p; }
    function isChainSupported(uint64) external pure returns (bool) { return true; }
    function _check(bytes calldata a) internal pure {
        bytes4 t = a.length >= 4 ? bytes4(a[:4]) : bytes4(0);
        if (a.length != 0 && t != 0xa69dd4aa && t != 0x181dcf10 && t != 0x97a657c9) revert InvalidExtraArgsTag();
    }
    function getFee(uint64, CCIPClient.EVM2AnyMessage calldata m) external pure returns (uint256) { _check(m.extraArgs); return 0.0002 ether; }
    function ccipSend(uint64, CCIPClient.EVM2AnyMessage calldata m) external payable returns (bytes32 id) {
        require(msg.value >= fee, "fee");
        _check(m.extraArgs);
        lastExtraArgs = m.extraArgs;
        id = bytes32(++n);
        peer.deliver(abi.decode(m.receiver, (address)), CCIPClient.Any2EVMMessage(id, localSelector, abi.encode(msg.sender), m.data, new CCIPClient.EVMTokenAmount[](0)));
    }
    function deliver(address receiver, CCIPClient.Any2EVMMessage calldata m) external {
        require(msg.sender == address(peer), "peer");
        IAny2EVMMessageReceiver(receiver).ccipReceive(m);
    }
}
