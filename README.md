# PROMETHEUS: permissionless autonomous financial infrastructure

Backend-only, no-registration protocol plus an agent runtime. Real Solidity contracts and a real Python agent layer, tested end to end on two live EVM nodes.

## What is built (and what is not)

| Engine | Status |
|---|---|
| 01 Risk origination | **Built**: PRISM spec (canonical hash), `PrismRegistry`, originator agent. Automated risk *discovery* is not built. |
| 02 Risk auctions | **Built**: uniform-price tranche auctions, ordering verified on-chain |
| 03 Tranching | **Built**: junior/mezz/senior waterfall, 3 distinct claim types (ERC-1155) |
| 07 Collateral | **Partial**: full escrow, no double pledge inside the market; no cross-protocol encumbrance registry |
| 08 Execution | **Built**: ERC-7683-style intents, gasless EIP-712 orders, solver agent |
| 09 Settlement | **Partial**: per-order settlement via messenger adapters; no multilateral netting |
| 11 Intelligence | **Partial**: multi-source median oracle, risk graph with observed vs inferred edges |
| Agents / policy | **Built**: keeper, underwriter, solver, relayer (local), indexer, `MandateAccount` bounded autonomy |
| 04, 05, 06, 10, 12 | **Not built**: liquidity discovery, credit, synthetic markets, capital allocation, portfolio insurance |

## Cross-chain: what "interoperable" means here
* Same contracts deploy unchanged to any EVM chain (compiled for `paris`, no PUSH0).
* Value moves by **solver-fronted intents**: the user's funds are escrowed on the origin chain and released only after a verified message from the trusted destination settler. There is no pooled bridge.
* Messaging goes through `IMessenger` adapters. **Chainlink CCIP** is implemented (`CCIPMessenger`); Hyperlane / LayerZero adapters implement the same 2-function interface.
* Settlement is asynchronous, not atomic. Funds are safe by construction (refund after deadline plus grace) but a fill can be delayed by messaging latency.
* Non-EVM chains (Solana etc.) are NOT covered and need separate programs.

## Run everything locally (one command)
```bash
npm ci && bash scripts/local_demo.sh
```
Starts two chains (31337, 31338), deploys, wires and locks, then runs: auction, depeg, payout, and a cross-chain transfer.

## Tests
```bash
npx hardhat test                 # 23 contract tests
cd python && python -m pytest    # 6 unit tests
```

## Security status
Unaudited. Testnets only until an independent audit and a legal review. Mainnet deploy is blocked in `scripts/deploy.js` unless `I_UNDERSTAND_UNAUDITED=yes`. `MockERC20`, `MockRatioFeed`, `MockMessenger` are test-only.
See `docs/ARCHITECTURE.md` (invariants, trust assumptions, known limitations) and `docs/DEPLOY.md` (GitHub, testnets, hosting).
