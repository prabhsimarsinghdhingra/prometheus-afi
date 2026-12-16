// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {IRatioFeed} from "../interfaces/IOracle.sol";

/// @notice TEST/TESTNET ONLY controllable feed.
contract MockRatioFeed is IRatioFeed {
    uint256 public ratio = 1e18;
    uint256 public updatedAt;
    constructor() { updatedAt = block.timestamp; }
    function set(uint256 r) external { ratio = r; updatedAt = block.timestamp; }
    function setWithTime(uint256 r, uint256 t) external { ratio = r; updatedAt = t; }
    function latest() external view returns (uint256, uint256) { return (ratio, updatedAt); }
}
