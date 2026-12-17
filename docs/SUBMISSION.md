# Submission: PROMETHEUS, a permissionless autonomous financial infrastructure backend

**Repository:** https://github.com/prabhsimarsinghdhingra/prometheus-afi  (tagged `v1.0-submission`)
**Live evidence (addresses, transactions):** `docs/LIVE_DEPLOYMENT.md`. **Master specification:** `docs/MASTER_SPEC.md`.

## What was built
A backend-only protocol: Solidity contracts plus a Python agent runtime. It originates and auctions risk, tranches it, settles it through a deterministic loss waterfall, lends against collateral and verified protection, nets obligations, and moves assets between blockchains using intents and Chainlink CCIP. No front end, no accounts, no registration, and no admin key once locked.

## Requirement by requirement (from the brief)
| Requirement | Evidence | Honest status |
|---|---|---|
| "Create every aspect" (12 engines, PRISM, agents, risk maths, auctions, schemas, cross-chain, invariants, fees) | `MASTER_SPEC.md` sections 2 to 10, each engine mapped to code and status | 10 of 12 engines built; discovery and oracle intelligence are partial |
| "NOT a simulation: real code on real networks" | Deployed and locked on **Ethereum Sepolia and Base Sepolia**; live auction, depeg, payout (46,666.67 on 100,000 cover); live CCIP transfers (`LIVE_DEPLOYMENT.md`) | Testnets only. Test token and price feeds are mocks |
| "Work on all networks" | Same contracts deploy to any EVM chain (compiled for `paris`); chain pairs connect through a pluggable `IMessenger` (CCIP implemented) | **EVM only.** A literal "all networks" is not possible; Solana and other non-EVM chains are design only (`SOLANA_PORT.md`) |
| "Asset transfer and interactions between networks; interoperability" | `IntentSettler` + `CCIPMessenger`; 4 live round trips, both directions, including after locking; no pooled bridge | Asynchronous, not atomic (about 15 minutes). Funds stay safe: refund after deadline plus grace |
| "Backend only, permissionless, no registration" | No UI; anyone can run a keeper, solver or underwriter; gasless EIP-712 orders; bootstrap locked, no owner functions | The deployer wires the chains once before locking (disclosed) |
| "V1 master specification" | `docs/MASTER_SPEC.md` | Complete for what exists; unbuilt parts are marked **Spec only** |

## How to verify in five minutes
```bash
git clone https://github.com/prabhsimarsinghdhingra/prometheus-afi && cd prometheus-afi
npm ci && bash scripts/local_demo.sh        # two local chains: auction + payout, cross-chain transfer, credit default, netting
npx hardhat test                             # 45 contract tests incl. randomised solvency tests
```
Then open `docs/LIVE_DEPLOYMENT.md` and click the explorer links (Sepolia and Base Sepolia).

## Assurance performed, and not performed
Done: 45 contract tests, 17 Python tests, randomised conservation tests, a Slither static-analysis pass (20 findings reduced to 9, each explained), live testnet runs. One real bug each was found by static analysis (liquidation on an invalid oracle) and by live testing (message-layout error that mocks could not catch); both are fixed with regression tests (`SECURITY.md`).
**Not done:** independent audit, formal verification, legal review, production oracles, mainnet deployment. The code must not hold real funds until those are complete.

## How it was built
Built by the author with AI coding assistance (Claude). The author ran, debugged, deployed and verified every component on live testnets and can walk through any part of the design.
