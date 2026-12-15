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
    constructor(uint64 sel) { localSelector = sel; }
    function setPeer(MockCCIPRouter p) external { require(address(peer) == address(0)); peer = p; }
    function isChainSupported(uint64) external pure returns (bool) { return true; }
    function getFee(uint64, CCIPClient.EVM2AnyMessage calldata) external view returns (uint256) { return fee; }
    function ccipSend(uint64, CCIPClient.EVM2AnyMessage calldata m) external payable returns (bytes32 id) {
        require(msg.value >= fee, "fee");
        id = bytes32(++n);
        peer.deliver(abi.decode(m.receiver, (address)), CCIPClient.Any2EVMMessage(id, localSelector, abi.encode(msg.sender), m.data, new CCIPClient.EVMTokenAmount[](0)));
    }
    function deliver(address receiver, CCIPClient.Any2EVMMessage calldata m) external {
        require(msg.sender == address(peer), "peer");
        IAny2EVMMessageReceiver(receiver).ccipReceive(m);
    }
}
