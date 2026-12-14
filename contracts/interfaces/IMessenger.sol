// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Transport-agnostic cross-chain message layer. Adapters exist per messaging network
///         (Chainlink CCIP implemented; Hyperlane / LayerZero / Wormhole adapters implement the same interface).
interface IMessenger {
    function send(uint256 dstChainId, address dstSettler, bytes calldata payload, address refundTo)
        external
        payable
        returns (bytes32 messageId);

    function quote(uint256 dstChainId, bytes calldata payload) external view returns (uint256 fee);
}

interface IMessageReceiver {
    function onMessage(uint256 srcChainId, address srcSender, bytes calldata payload) external;
}
