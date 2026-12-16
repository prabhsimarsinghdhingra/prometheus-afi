// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IOracle, IRatioFeed} from "../interfaces/IOracle.sol";

/// @title DiverseOracle
/// @notice Defends against the most common oracle failure, N feeds that are secretly ONE source. Every feed carries a
///         `family` label (its data lineage: e.g. keccak("chainlink"), keccak("pyth"), keccak("uniswap-twap")). All fresh feeds
///         of a family are collapsed into ONE vote (their median), so adding ten feeds from one provider adds no voting power.
///         A reading is valid only if >= minFamilies distinct families are fresh and the family values agree within maxSpreadBps.
/// @dev    Family labels are CLAIMS fixed at deployment: the contract cannot verify lineage. Treat them as part of the
///         instrument's disclosure and check them with python/prometheus/independence.py and independent attesters.
///         What this removes is *accidental, undeclared* concentration and vote-stuffing, not a lying deployer.
contract DiverseOracle is IOracle {
    struct Src { IRatioFeed feed; bytes32 family; }

    Src[] private _src;
    uint8 public immutable minFamilies;
    uint32 public immutable maxStaleness;
    uint16 public immutable maxSpreadBps;

    error BadConfig();

    constructor(address[] memory feeds, bytes32[] memory families, uint8 minFamilies_, uint32 maxStaleness_, uint16 maxSpreadBps_) {
        uint256 n = feeds.length;
        if (n == 0 || n > 16 || families.length != n || minFamilies_ < 2 || maxStaleness_ == 0) revert BadConfig();
        uint256 distinct = 0;
        for (uint256 i = 0; i < n; i++) {
            if (feeds[i] == address(0) || families[i] == bytes32(0)) revert BadConfig();
            bool seenFeed = false;
            bool seenFam = false;
            for (uint256 j = 0; j < i; j++) {
                if (feeds[j] == feeds[i]) seenFeed = true;
                if (families[j] == families[i]) seenFam = true;
            }
            if (seenFeed) revert BadConfig();
            if (!seenFam) distinct++;
            _src.push(Src(IRatioFeed(feeds[i]), families[i]));
        }
        if (distinct < minFamilies_) revert BadConfig();
        minFamilies = minFamilies_; maxStaleness = maxStaleness_; maxSpreadBps = maxSpreadBps_;
    }

    function sourceCount() external view returns (uint256) { return _src.length; }
    function sourceAt(uint256 i) external view returns (address feed, bytes32 family) { return (address(_src[i].feed), _src[i].family); }

    function read() external view returns (bool valid, uint256 median) {
        uint256 n = _src.length;
        uint256[] memory val = new uint256[](n);
        bytes32[] memory fam = new bytes32[](n);
        uint256 c = 0;
        for (uint256 i = 0; i < n; i++) {
            try _src[i].feed.latest() returns (uint256 r, uint256 t) {
                if (r > 0 && t <= block.timestamp && block.timestamp - t <= maxStaleness) { val[c] = r; fam[c] = _src[i].family; c++; }
            } catch {}
        }
        // one vote per family = median of that family's fresh values
        uint256[] memory votes = new uint256[](c);
        bytes32[] memory done = new bytes32[](c);
        uint256 nv = 0;
        for (uint256 i = 0; i < c; i++) {
            bool seen = false;
            for (uint256 k = 0; k < nv; k++) if (done[k] == fam[i]) { seen = true; break; }
            if (seen) continue;
            uint256[] memory tmp = new uint256[](c);
            uint256 m = 0;
            for (uint256 j = i; j < c; j++) if (fam[j] == fam[i]) tmp[m++] = val[j];
            done[nv] = fam[i];
            votes[nv++] = _median(tmp, m);
        }
        if (nv < minFamilies) return (false, 0);
        median = _median(votes, nv);
        uint256 lo = type(uint256).max; uint256 hi = 0;
        for (uint256 i = 0; i < nv; i++) { if (votes[i] < lo) lo = votes[i]; if (votes[i] > hi) hi = votes[i]; }
        if (((hi - lo) * 1e4) / median > maxSpreadBps) return (false, median);
        return (true, median);
    }

    function _median(uint256[] memory a, uint256 len) private pure returns (uint256) {
        for (uint256 i = 1; i < len; i++) {
            uint256 key = a[i]; uint256 j = i;
            while (j > 0 && a[j - 1] > key) { a[j] = a[j - 1]; j--; }
            a[j] = key;
        }
        return len % 2 == 1 ? a[len / 2] : (a[len / 2 - 1] + a[len / 2]) / 2;
    }
}
