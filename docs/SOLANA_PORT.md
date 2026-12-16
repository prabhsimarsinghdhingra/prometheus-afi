# Solana / non-EVM port: design only (no Solana code was written)

This environment has no Rust or Solana toolchain, so nothing here could be compiled or tested. Shipping untested Rust that handles funds
would be worse than shipping a design. This document is the specification for an implementation that can be built and tested with
Anchor + a local validator (`solana-test-validator` or LiteSVM) by a Solana engineer.

## Mapping
| EVM | Solana (Anchor) |
|---|---|
| `PrismRegistry` | PDA `["spec", hash]` -> {creator, created_at, uri}; attestations PDA `["att", hash, attester]` |
| `PrometheusMarket` series | PDA `["series", id]`; quotes PDA `["quote", id, tranche, idx]`; escrow = SPL token vault PDA owned by the program |
| ERC-1155 claims (protection, junior, mezz, senior) | 4 SPL mints per series (Token-2022 or classic), mint authority = program PDA |
| `MultiSourceOracle` / `DiverseOracle` | Pyth and Switchboard price accounts as separate **families**; require `publish_time` freshness and a confidence-interval bound; median of family votes |
| `finalize` ordering proof | Same strict-permutation check, but compute units and account limits force `MAX_QUOTES` ~ 24 per tranche; pass quotes via `remaining_accounts` + address lookup tables |
| `poke`, `expire`, `cancelStale` | Same permissionless instructions (keeper = any wallet) |
| `CollateralLedger` | PDA per (owner, mint) with `free`/`encumbered`; pledges as PDAs |
| `IntentSettler` | Order PDA `["order", order_id]`; escrow vault PDA; solver fill = SPL transfer + CPI to the messaging program |
| `MandateAccount` | Program-owned smart wallet with allow-listed program ids and per-mint spend limits (or a Squads-style policy) |
| ERC-7683 | Not applicable on Solana; keep the same field set (`Output` already uses `bytes32` for tokens/recipients) |

## Cross-chain interop changes needed on the EVM side first
* `IntentSettler` payload is `abi.encode(bytes32 orderId, address solver)`. A Solana solver address is 32 bytes: introduce payload v2 `abi.encode(bytes32 orderId, bytes32 solver, uint8 version)` and an address-width-aware settle path. Same for `FillData` (user/recipient as `bytes32`).
* Add a Solana-aware messenger adapter implementing `IMessenger` (Chainlink CCIP lane if available for your route, or Wormhole). **Verify current Solana support and message formats from the provider's docs; they change.**
* Chain ids: Solana has no EVM chain id; define a protocol-level chain id registry (e.g. Wormhole chain ids) used in `remoteSettler`.

## Acceptance tests for the port
Auction (ordering proof, under-fill cancel), breach observation/trigger, waterfall conservation, fee accrual, replayed message rejection,
refund after grace, oracle-family quorum, plus a **cross-VM round trip** EVM testnet <-> Solana devnet using the same PRISM spec hash.

## Effort and risk
Roughly the size of the EVM core again, plus the messaging adapter; the dominant risks are compute limits on the auction and oracle semantics
(Pyth confidence/staleness differ from Chainlink heartbeats). Treat as a separate audit scope.
