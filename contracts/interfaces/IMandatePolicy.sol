// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Optional portfolio-level policy hook for MandateAccount. Reverts (or returns false) to block an agent call.
interface IMandatePolicy {
    function validate(address agent, address target, bytes calldata data) external returns (bool);
}
