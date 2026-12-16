// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IMessenger, IMessageReceiver} from "../interfaces/IMessenger.sol";

/// @notice TEST / LOCAL-DEMO ONLY. `deliver` is open to anyone, which is NOT secure.
///         Production uses CCIPMessenger (or another audited adapter implementing IMessenger).
contract MockMessenger is IMessenger {
    address public immutable deployer;
    address public settler;
    uint256 public fee = 0.0001 ether;
    uint256 public sent;

    event MessageSent(uint256 indexed id, uint256 dstChainId, address srcSettler, address dstSettler, bytes payload);

    constructor() { deployer = msg.sender; }

    function bindSettler(address s) external { require(msg.sender == deployer && settler == address(0), "bound"); settler = s; }
    function setFee(uint256 f) external { fee = f; }
    function quote(uint256, bytes calldata) external view returns (uint256) { return fee; }

    function send(uint256 dstChainId, address dstSettler, bytes calldata payload, address refundTo)
        external payable returns (bytes32)
    {
        require(msg.sender == settler, "not settler");
        require(msg.value >= fee, "fee");
        if (msg.value > fee) { (bool ok,) = refundTo.call{value: msg.value - fee}(""); require(ok, "refund"); }
        emit MessageSent(sent, dstChainId, msg.sender, dstSettler, payload);
        return bytes32(sent++);
    }

    function deliver(uint256 srcChainId, address srcSettler, address dstSettler, bytes calldata payload) external {
        IMessageReceiver(dstSettler).onMessage(srcChainId, srcSettler, payload);
    }
}
