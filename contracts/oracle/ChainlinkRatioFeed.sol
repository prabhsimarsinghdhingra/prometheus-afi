// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRatioFeed} from "../interfaces/IOracle.sol";

interface AggregatorV3Like {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @notice Adapts Chainlink feeds into a 1e18 ratio: numerator/denominator (or numerator vs 1.0 if denominator unset).
///         e.g. stETH/USD over ETH/USD => stETH/ETH ; USDC/USD alone => depeg ratio vs $1.
contract ChainlinkRatioFeed is IRatioFeed {
    AggregatorV3Like public immutable num;
    AggregatorV3Like public immutable den;
    uint8 private immutable _numDec;
    uint8 private immutable _denDec;

    constructor(address numerator, address denominator) {
        require(numerator != address(0), "num");
        num = AggregatorV3Like(numerator);
        den = AggregatorV3Like(denominator);
        _numDec = AggregatorV3Like(numerator).decimals();
        _denDec = denominator == address(0) ? 0 : AggregatorV3Like(denominator).decimals();
    }

    function latest() external view returns (uint256 ratio, uint256 updatedAt) {
        (, int256 a,, uint256 ta,) = num.latestRoundData();
        require(a > 0 && ta > 0, "bad num");
        if (address(den) == address(0)) return ((uint256(a) * 1e18) / (10 ** _numDec), ta);
        (, int256 b,, uint256 tb,) = den.latestRoundData();
        require(b > 0 && tb > 0, "bad den");
        ratio = (uint256(a) * (10 ** _denDec) * 1e18) / (uint256(b) * (10 ** _numDec));
        updatedAt = ta < tb ? ta : tb;
    }
}
