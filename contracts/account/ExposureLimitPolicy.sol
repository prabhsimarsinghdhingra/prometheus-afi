// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IMandatePolicy} from "../interfaces/IMandatePolicy.sol";
import {PrometheusMarket} from "../core/PrometheusMarket.sol";

/// @title ExposureLimitPolicy (on-chain portfolio-level risk policy)
/// @notice Caps an agent account's TOTAL underwriting commitments and its concentration by COMMON CAUSE
///         (collateral/payout asset and resolution oracle), because individually attractive positions that share an
///         oracle or stablecoin fail together. Enforced on-chain on every agent underwriting call, so a compromised or
///         over-eager AI cannot exceed it. Limits default to zero (deny) until the owner sets them. Exposure is released
///         once a series is Settled or Cancelled.
contract ExposureLimitPolicy is IMandatePolicy {
    struct Rec { uint256 amount; address asset; address oracle; bool released; uint256 seriesId; }

    address public immutable owner;
    address public immutable account;
    PrometheusMarket public immutable market;

    uint256 public maxTotal;
    mapping(address => uint256) public maxPerAsset;
    mapping(address => uint256) public maxPerOracle;
    uint256 public total;
    mapping(address => uint256) public byAsset;
    mapping(address => uint256) public byOracle;
    Rec[] public recs;

    event Recorded(uint256 indexed recIdx, uint256 indexed seriesId, uint256 amount, address asset, address oracle);
    event Released(uint256 indexed recIdx, uint256 amount);

    error NotOwner(); error NotAccount(); error LimitExceeded(string which); error NotReleasable();

    constructor(address owner_, address account_, PrometheusMarket market_) { owner = owner_; account = account_; market = market_; }

    modifier onlyOwner() { if (msg.sender != owner) revert NotOwner(); _; }
    function setMaxTotal(uint256 v) external onlyOwner { maxTotal = v; }
    function setMaxPerAsset(address a, uint256 v) external onlyOwner { maxPerAsset[a] = v; }
    function setMaxPerOracle(address o, uint256 v) external onlyOwner { maxPerOracle[o] = v; }

    function validate(address, address target, bytes calldata data) external returns (bool) {
        if (msg.sender != account) revert NotAccount();
        if (target != address(market) || data.length < 4 || bytes4(data[:4]) != PrometheusMarket.submitQuote.selector) return true;
        (uint256 id,, uint128 capacity,) = abi.decode(data[4:], (uint256, uint8, uint128, uint16));
        PrometheusMarket.Series memory s = market.getSeries(id);
        address asset = address(s.asset); address oracle = address(s.oracle);
        if (total + capacity > maxTotal) revert LimitExceeded("total");
        if (byAsset[asset] + capacity > maxPerAsset[asset]) revert LimitExceeded("asset");
        if (byOracle[oracle] + capacity > maxPerOracle[oracle]) revert LimitExceeded("oracle");
        total += capacity; byAsset[asset] += capacity; byOracle[oracle] += capacity;
        recs.push(Rec(capacity, asset, oracle, false, id));
        emit Recorded(recs.length - 1, id, capacity, asset, oracle);
        return true;
    }

    /// @notice Anyone can free recorded exposure once the series has resolved.
    function release(uint256 recIdx) external {
        Rec storage r = recs[recIdx];
        PrometheusMarket.State st = market.getSeries(r.seriesId).state;
        if (r.released || (st != PrometheusMarket.State.Settled && st != PrometheusMarket.State.Cancelled)) revert NotReleasable();
        r.released = true;
        total -= r.amount; byAsset[r.asset] -= r.amount; byOracle[r.oracle] -= r.amount;
        emit Released(recIdx, r.amount);
    }
}
