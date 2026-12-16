# Security pack (self-assessment + audit-readiness)

**Status: NOT independently audited. Testnets only.** Everything below is the author's own assurance work; it narrows what an auditor
must find, it does not replace one. No formal verification has been performed.

## 1. Assurance performed
| Activity | Result |
|---|---|
| Unit + scenario tests (Hardhat) | 44 passing |
| Randomised conservation tests | 40 random protection markets; 15 random signed netting rings. Funds conserved exactly (incl. fees); only rounding dust remains |
| Static analysis: Slither 0.11.6 (`reports/slither-2026-12-14.json`) | 20 findings on first pass -> 9 after fixes, all 9 triaged below |
| End-to-end demo on two live EVM nodes | passing (`scripts/local_demo.sh`) |
| CCIP adapter path through paired mock routers + preflight checks | passing (mock, not the live network) |

### Findings fixed during review
1. **Real bug:** `CreditMarket.liquidate` ignored the oracle's validity flag. On the overdue-loan path it could liquidate at a price from a failed/disagreeing oracle read. Now reverts `NotEligible` (regression test `liquidation must never use an invalid oracle`).
2. Checks-effects-interactions reordered in `borrow` and `liquidate` (state and accounting written before external calls).
3. Liquidation rounding collapsed to a single ceil division (previously double rounding could shave 1 unit from lenders).
4. `ChainlinkRatioFeed` now rejects zero `updatedAt` timestamps.
5. Agent call path (`MandateAccount.execute`) split from the owner path so it can never forward ETH.
6. Locals explicitly initialised.

7. **Found in live testnet testing (not by any tool):** `CCIPMessenger` declared Chainlink's `EVM2AnyMessage` fields in the wrong order (`extraArgs` before `feeToken`). The local mock router shared the same wrong struct, so every test passed, while the real routers rejected every quote. Fixed, and `test/Preflight.test.js` now pins the function selectors to Chainlink's published signatures. Lesson: mocks that share your own types cannot validate your ABI; only the real contracts can.

### Remaining Slither findings (9) and why they stand
| Finding | Verdict |
|---|---|
| High `arbitrary-send-eth` MandateAccount._call | Owner-only path (`ownerExecute`); the owner is the account's sole authority. Agent path has no value. Intended. |
| Medium `incorrect-equality` x2 (`breachSince == 0`, `shortfall == 0`) | Sentinel-zero checks on values the contract itself sets, not on balances. Intended. |
| Medium `reentrancy-no-eth` x2 (`liquidate`, `coverShortfall`) | Both are `nonReentrant`; external callees (ledger, protection market, loan token) are immutable. Residual risk: a malicious ERC-777-style loan token. Use plain ERC-20s only. |
| Medium `unused-return` x4 | Intentionally discarded (`ok` flag in a view, round-data fields, CCIP message id). Not security relevant. |

## 2. Trust assumptions (what a user must trust)
| Component | Trusted for | If it fails |
|---|---|---|
| Oracle (MultiSourceOracle / DiverseOracle) | Truthful ratio, liveness | Wrong payouts or no payouts; credit prices wrong. **Largest residual risk.** |
| Messenger (CCIP) + remote settler config | Message authenticity and delivery | Delayed settlement; spoofed settlement if the messaging network is compromised |
| Deployer bootstrap | Setting the right remotes once | Can mis-wire before `lock()`; run `scripts/ccip_preflight.js` and review before locking |
| Keepers | Calling `poke`/`finalize`/`expire` | Liveness only: funds stay safe, a breach may go unpaid if nobody pokes in time |
| Solvers | Filling intents | Orders go unfilled; user refunds after deadline + grace |
| Collateral/loan tokens | Plain ERC-20 behaviour | Fee-on-transfer rejected; rebasing/ERC-777/blacklisting tokens are unsupported |

## 3. Attack surface, mitigations, residual risk
* **Oracle manipulation:** median + quorum + staleness + spread; `DiverseOracle` gives one vote per declared data family; observation window before payout; no new cover during breach. Residual: family labels are declarations; flash-loan skew of a thin TWAP; use `independence.py` and attestations.
* **Adverse selection:** purchase blocked while oracle breached/invalid or breach observed. Residual: informed buyers before an unobserved breach.
* **Auction censorship / griefing:** on-chain proof that the keeper's ordering is a complete strictly sorted permutation; quotes are escrowed (no free option); stale auctions cancelable.
* **Cross-chain replay / forgery:** order id = hash of full order data; settled-once state; messenger and remote-settler authentication; chain id binding. Residual: late message after refund window (grace period mitigates; solvers must not fill near deadline).
* **Agent compromise:** `MandateAccount` limits (targets, selectors, spend, expiry, pause) plus `ExposureLimitPolicy`. Residual: any allowed target is trusted by definition.
* **Signature replay (netting):** EIP-712 domain includes chain id and contract; per-payer nonces; deadlines.
* **Economic:** protection credit is haircut and hard-capped; correlated tail priced off-chain by `portfolio.py` (not enforced on-chain beyond exposure policy).

## 4. Invariants to hand to auditors (also the properties to formally verify)
1. Market: `sum(redeemable) + payoutTotal <= maxPayout + netPremium`; `payoutTotal <= coverageSold`; contract balance >= all outstanding claims in every state.
2. Waterfall: senior loss > 0 implies junior and mezzanine fully lost.
3. Ledger: `encumbered + free` per (owner, token) equals deposits minus withdrawals minus seized; pledged never exceeds free at pledge time.
4. Credit: `lent <= totalAssets`; share price never decreases except by recorded loss; debt at origination <= `min(LTV + protection credit, hard cap)`.
5. Intent: escrow leaves only by authenticated message or timed refund; each order settles at most once.
6. Netting: sum of internal balances per token is invariant under `settle`.
7. Synthetic: long supply == short supply == pot; payouts sum to pot.

## 5. What to do next (cannot be done in code)
1. Freeze scope at a git tag; give auditors this file, `docs/ARCHITECTURE.md`, `reports/`, the test suite and the demo.
2. Commission **two independent audits** (one firm, one competitive contest) of: PrometheusMarket, CreditMarket, IntentSettler + CCIPMessenger, NettingSettlement, CollateralLedger, MandateAccount + policy, oracles.
3. Ask a formal-verification vendor to prove invariants 1, 3, 6 and 7 (Certora/Halmos-style).
4. Run the live testnet round trip (`scripts/ccip_preflight.js`, `scripts/testnet_roundtrip.js`) and keep the reports.
5. Launch behind hard exposure caps, a public bug bounty and monitoring/alerts (indexer + keeper logs).
