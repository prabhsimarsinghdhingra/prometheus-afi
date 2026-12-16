// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Resolution oracle used by protection series. `ratio` is 1e18-scaled (1e18 == parity).
interface IOracle {
    function read() external view returns (bool valid, uint256 ratio);
}

/// @notice A single data source that reports a 1e18-scaled ratio and when it was last updated.
interface IRatioFeed {
    function latest() external view returns (uint256 ratio, uint256 updatedAt);
}
