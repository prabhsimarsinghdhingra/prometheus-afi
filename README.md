# PROMETHEUS: permissionless autonomous financial infrastructure

Backend-only, no-registration protocol plus an agent runtime. Real Solidity contracts and a real Python agent layer, tested end to end on two live EVM nodes.

## What is built (and what is not)

| Engine | Status | Code |
|---|---|---|
| 01 Risk origination + discovery | **Built**: PRISM spec, registry, originator, and a discovery agent that reads ledger exposure, finds measurable oracles and drafts validated proposals (flags unsafe oracles, never auto-originates unless valid and enabled) | `PrismRegistry`, `prism.py`, `originator.py`, `discovery.py` |
| 02 Risk auctions | **Built**: uniform-price tranche auctions, ordering proven on-chain | `PrometheusMarket` |
| 03 Tranching | **Built**: junior/mezz/senior waterfall, 3 distinct claims | `PrometheusMarket` |
| 04 Liquidity discovery | **Built (off-chain)**: total-cost ranking and splitting across venues; on-chain adapter for `CreditMarket` | `liquidity.py` |
| 05 Credit & financing | **Built**: pooled lending, borrowing capacity counts only verified, haircut protection, default waterfall | `CreditMarket` |
| 06 Synthetic markets | **Built**: collateralised range contracts on any oracle variable | `SyntheticMarket` |
| 07 Collateral | **Built**: encumbrance ledger, no double pledging, priority, seize/release | `CollateralLedger` |
| 08 Execution | **Built**: ERC-7683-style intents, gasless orders, solver agent | `IntentSettler`, `solver.py` |
| 09 Settlement | **Built**: per-order cross-chain settlement (CCIP adapter) and on-chain multilateral netting of signed obligations (net debtors only need liquidity) | `IntentSettler`, `NettingSettlement`, `netting.py` |
| 10 Capital allocation | **Built (off-chain)**: mandate-driven allocator with independent verifier | `allocator.py` |
| 11 Intelligence | **Partial**: multi-source median oracle, observed-vs-inferred risk graph. No automatic dependency crawler. | `MultiSourceOracle`, `riskgraph.py` |
| 12 Portfolio / systemic risk | **Built**: correlated joint-tail simulation and capital charge (off-chain) plus an on-chain policy capping an agent account's total and common-cause (asset / oracle) exposure | `portfolio.py`, `ExposureLimitPolicy` |
| Agents / bounded autonomy | **Built**: keeper, underwriter, solver, relayer (local), indexer, `MandateAccount` | `agents/`, `MandateAccount` |

## Cross-chain: what "interoperable" means here
* Same contracts deploy unchanged to any EVM chain (compiled for `paris`, no PUSH0).
* Value moves by **solver-fronted intents**: the user's funds are escrowed on the origin chain and released only after a verified message from the trusted destination settler. There is no pooled bridge.
* Messaging goes through `IMessenger` adapters. **Chainlink CCIP** is implemented (`CCIPMessenger`); Hyperlane / LayerZero adapters implement the same 2-function interface.
* Settlement is asynchronous, not atomic. Funds are safe by construction (refund after deadline plus grace) but a fill can be delayed by messaging latency.
* Non-EVM chains (Solana etc.) are NOT covered and need separate programs.

**Submission overview: `docs/SUBMISSION.md`. Master specification: `docs/MASTER_SPEC.md`. Live deployment evidence: `docs/LIVE_DEPLOYMENT.md` (generate with `node scripts/make_submission.js`).**

**Step-by-step execution guide: `docs/RUNBOOK.md`** (local proof, GitHub, testnet deploy, live CCIP round trip, running a market, hosting agents).

## Run everything locally (one command)
```bash
npm ci && bash scripts/local_demo.sh
```
Starts two chains (31337, 31338), deploys, wires and locks, then runs: auction, depeg, payout, and a cross-chain transfer.

## Tests
```bash
npx hardhat test                 # 44 contract tests (incl. randomised solvency and netting)
cd python && python -m pytest    # 14 unit tests
```

## Security status
Unaudited. Testnets only until an independent audit and a legal review. Mainnet deploy is blocked in `scripts/deploy.js` unless `I_UNDERSTAND_UNAUDITED=yes`. `MockERC20`, `MockRatioFeed`, `MockMessenger` are test-only.
See `docs/ARCHITECTURE.md` (invariants, trust assumptions, known limitations) and `docs/DEPLOY.md` (GitHub, testnets, hosting).

## Closing the "cannot be fixed by code alone" list
| Item | What was done | What is still required from you |
|---|---|---|
| Non-EVM chains | `docs/SOLANA_PORT.md`: complete account/instruction mapping, required EVM payload changes, acceptance tests. **No Solana code**: no Rust toolchain was available and untested fund-handling Rust would be unsafe. | A Solana engineer to implement and test it |
| Live CCIP | `scripts/ccip_preflight.js` (read-only wiring and route checks, tested against mock routers) and `scripts/testnet_roundtrip.js` (full live acceptance test with assertions and a JSON report) | **Run them on real testnets** with funded keys. They have not been run live |
| Audit / FV / legal | Slither run and triaged (20 -> 9 findings, 1 real bug fixed), randomised conservation tests, `docs/SECURITY.md` (threat model, invariants, audit scope), `docs/LEGAL_BRIEF.md` (scoping brief for counsel), operator denylist hook | A professional audit, formal verification and a lawyer's opinion. Not replaceable by code |
| Oracle independence | `DiverseOracle` (one vote per declared data family), `independence.py` (correlation, effective sources, lead-lag copying, identical-value rate, median manipulation cost), regression test for the vote-stuffing attack | Honest family labels, real feed histories to analyse, and independent attestation of lineage |

