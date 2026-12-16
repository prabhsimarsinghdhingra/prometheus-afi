// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IOracle, IRatioFeed} from "../interfaces/IOracle.sol";

/// @title MultiSourceOracle
/// @notice Immutable median oracle over N ratio feeds with quorum, staleness and spread checks.
/// @dev No admin. Returns valid=false (never a guess) when quorum / freshness / agreement fail.
///      NOTE: N feeds are not N independent sources. Independence must be assessed off-chain
///      (see python/prometheus/riskgraph.py) and disclosed through PrismRegistry attestations.
contract MultiSourceOracle is IOracle {
    IRatioFeed[] private _sources;
    uint8 public immutable minSources;
    uint32 public immutable maxStaleness;
    uint16 public immutable maxSpreadBps; // 10000 effectively disables the spread check

    error BadConfig();

    constructor(address[] memory feeds, uint8 minSources_, uint32 maxStaleness_, uint16 maxSpreadBps_) {
        if (minSources_ == 0 || feeds.length < minSources_ || feeds.length > 16 || maxStaleness_ == 0) revert BadConfig();
        for (uint256 i = 0; i < feeds.length; i++) {
            if (feeds[i] == address(0)) revert BadConfig();
            for (uint256 j = 0; j < i; j++) if (feeds[j] == feeds[i]) revert BadConfig();
            _sources.push(IRatioFeed(feeds[i]));
        }
        minSources = minSources_;
        maxStaleness = maxStaleness_;
        maxSpreadBps = maxSpreadBps_;
    }

    function sourceCount() external view returns (uint256) {
        return _sources.length;
    }

    function sourceAt(uint256 i) external view returns (address) {
        return address(_sources[i]);
    }

    function read() external view returns (bool valid, uint256 median) {
        uint256 n = _sources.length;
        uint256[] memory v = new uint256[](n);
        uint256 c = 0;
        for (uint256 i = 0; i < n; i++) {
            try _sources[i].latest() returns (uint256 r, uint256 t) {
                if (r > 0 && t <= block.timestamp && block.timestamp - t <= maxStaleness) v[c++] = r;
            } catch {}
        }
        if (c < minSources) return (false, 0);
        for (uint256 i = 1; i < c; i++) {
            uint256 key = v[i];
            uint256 j = i;
            while (j > 0 && v[j - 1] > key) {
                v[j] = v[j - 1];
                j--;
            }
            v[j] = key;
        }
        median = (c % 2 == 1) ? v[c / 2] : (v[c / 2 - 1] + v[c / 2]) / 2;
        if (((v[c - 1] - v[0]) * 1e4) / median > maxSpreadBps) return (false, median);
        return (true, median);
    }
}
