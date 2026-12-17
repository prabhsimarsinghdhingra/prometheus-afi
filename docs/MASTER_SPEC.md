# PROMETHEUS V1: master specification

Status legend: **Built** = implemented, tested, and exercised on live testnets or two-node local chains. **Partial** = implemented with stated limits.
**Spec only** = designed here, not implemented. Everything in this document refers to code in this repository.

## 1. Architecture: three layers, one rule
1. **Intelligence (off-chain, probabilistic):** pricing, discovery, risk graph, portfolio risk, allocation (`python/prometheus/*.py`).
2. **Verification (deterministic):** hard policy limits (`policy.py`), on-chain invariants (ordering proofs, oracle quorum, caps, `MandateAccount`, `ExposureLimitPolicy`).
3. **Execution (on-chain):** `PrometheusMarket`, `CreditMarket`, `SyntheticMarket`, `CollateralLedger`, `IntentSettler`, `NettingSettlement`.

Rule: AI output can only *propose*. Every action is filtered by layer 2 and re-validated by layer 3. No component has custody of user funds outside its own escrow, and after `lock()` no admin key exists.

```
 agents (keeper, underwriter, solver, originator, discovery, indexer)  -- signed PFAP messages / transactions -->
   policy.py hard limits --> MandateAccount (+ ExposureLimitPolicy) --> contracts (market, credit, synthetic, ledger, netting, settler)
   settler --> IMessenger (CCIPMessenger | any adapter) --> remote chain settler
```

## 2. PRISM: Programmable Risk and Instrument Specification Model (Built)
A PRISM instrument is a JSON object, canonicalised (sorted keys, no whitespace, ASCII) and hashed with keccak256. The hash is the instrument's identity and is registered in `PrismRegistry` by anyone (`register`), with per-attester quality attestations (`attest`: Unverified / DataVerified / SecurityReviewed).
Families: `PARAMETRIC_PROTECTION` (implemented end to end), `DERIVATIVE` (SyntheticMarket), `CREDIT` and `FINANCING` (CreditMarket), `YIELD`, `SETTLEMENT` (NettingSettlement / IntentSettler); the validator currently enforces rules for the protection family only.

```json
{ "spec_version": "1.0", "instrument_type": "PARAMETRIC_PROTECTION",
  "underlying": {"asset": "LST_ETH", "reference": "ETH"},
  "event": {"metric": "MEDIAN_RATIO", "operator": "LESS_THAN", "threshold": 0.95, "observation_window": 3600},
  "payout": {"type": "LINEAR_SEVERITY", "maximum_payout": "100000000000", "currency": "USDC", "floor_ratio": 0.80},
  "duration": {"start": 1800000000, "end": 1802592000},
  "resolution": {"oracle_policy": "MULTI_SOURCE", "minimum_sources": 2, "finality_policy": "DEFINED"},
  "capital": {"collateralisation": "FULL", "collateral_asset": "USDC"},
  "market": {"auction_type": "UNIFORM_PRICE", "tranches": ["JUNIOR", "MEZZANINE", "SENIOR"]} }
```
Validation (`prism.validate`): required fields; `LESS_THAN` events only; `0 < floor_ratio < threshold`; positive integer payout in token base units; `end > start`; `collateralisation` must be `FULL`; `minimum_sources >= 2`. `prism.to_market_params` maps a valid spec to `PrometheusMarket.createSeries` (default tranche split 10/20/70).

## 3. The twelve engines and their interfaces
| # | Engine | On-chain interface (key functions) | Off-chain module | Status |
|---|---|---|---|---|
| 01 | Risk origination / discovery | `PrismRegistry.register/attest/exists` | `prism.py`, `agents/originator.py`, `discovery.py` | Built (discovery drafts proposals; it does not crawl arbitrary protocols) |
| 02 | Risk auctions | `PrometheusMarket.submitQuote/finalize/cancelStale/claimPosition` | `agents/underwriter.py`, `agents/keeper.py` | Built, live on Sepolia |
| 03 | Tranching | tranche tokens (ERC-1155 ids `series*4+1..3`), `redeemTranche` | n/a | Built |
| 04 | Liquidity discovery | `CreditMarket` views | `liquidity.py` (`best_package`, `CreditMarketAdapter`) | Partial (one venue adapter) |
| 05 | Credit and financing | `CreditMarket.supply/withdraw/borrow/repay/liquidate/coverShortfall/maxDebt` | adapter above | Built (local), not deployed to testnet |
| 06 | Synthetic markets | `SyntheticMarket.create/mintPair/redeemPair/settle/settleFallback/redeem` | n/a | Built (deployed, not exercised live) |
| 07 | Collateral | `CollateralLedger.deposit/pledge/pledgeFor/release/seize` | n/a | Built |
| 08 | Execution | `IntentSettler.open/openFor/fill/onMessage/refund` | `agents/solver.py` | Built, live both directions |
| 09 | Clearing and settlement | `NettingSettlement.settle`; per-order settlement in `IntentSettler` | `netting.py` | Built (netting verified locally, not live) |
| 10 | Capital allocation | n/a | `allocator.py` (`allocate` + independent `verify`) | Built (off-chain) |
| 11 | Intelligence / oracles | `MultiSourceOracle`, `DiverseOracle`, `ChainlinkRatioFeed` | `independence.py`, `riskgraph.py` | Partial (no automatic dependency crawler) |
| 12 | Portfolio / systemic risk | `ExposureLimitPolicy.validate/release`, `MandateAccount` | `portfolio.py` | Built |

## 4. Agent protocol: PFAP v0 (Built as a library; transport not included)
`python/prometheus/pfap.py`. Every message is an **EIP-712 envelope** `Envelope(msgType, sender, nonce, expiry, payloadHash)` where `payloadHash = keccak256(canonical JSON payload)`.
Types and required payload fields: `RISK_PROPOSAL{specHash,uri}`, `QUOTE{chainId,market,seriesId,tranche,capacity,rateBps}`, `FILL_ATTEST{orderId,dstChainId,txHash}`, `AGENT_CARD{name,capabilities,chains}`.
Verification (`Verifier.verify`): schema, expiry (and a maximum look-ahead), payload hash, signature recovery equal to the claimed sender, and replay protection on `(sender, nonce)`. No registry or account is needed; identity is the signing address.
Agent classes and their implementations: intelligence (`discovery`, `riskgraph`, `independence`), financial engineering (`originator`, `prism`), underwriting (`underwriter`), execution (`solver`), verification (`policy`, on-chain policy contracts), infrastructure (`keeper`, `indexer`, mock `relayer`). Today agents coordinate through on-chain transactions; PFAP gives them a signed off-chain channel (not yet wired into the agents).

## 5. Risk mathematics
Notation: `T` = coverage seconds, `Y` = 365 days, `S` = tranche size, `r_t` = cleared annual rate (bps) of tranche `t`.
* **Quote model (off-chain):** `r_t = EL_t/T_years * (1 + lambda) + capitalCost + ops`, where `EL_t = E[clip(L - attach_t, 0, S_t)] / S_t` from Monte Carlo with event probability `1 - exp(-p*T_years)` and severity ~ Beta(2,3) (`pricing.py`). The auction, not the model, sets actual prices.
* **Severity:** `sev = clamp((threshold - ratio) / (threshold - floor), 0, 1)`, evaluated at the poke that confirms a breach persisted for `observation` seconds.
* **Premium paid by a buyer:** `W = sum_t r_t*S_t`; `premium = ceil(ceil(coverage*W / (maxPayout*1e4)) * remainingTime / Y)`.
* **Loss and waterfall:** `loss = coverageSold * sev`; junior absorbs first up to `S_junior`, then mezzanine, then senior. `redeemable_t = S_t - loss_t + share_t`, `share_t = netPremium * r_t*S_t / W`, `netPremium = premium pool - protocol fee`.
* **Solvency inequality (tested to the wei):** `sum(redeemable_t) + loss <= maxPayout + netPremium`.
* **Credit capacity:** `maxDebt = min(collateralValue*LTV + protectionUnits*(1-haircut), collateralValue*hardCap)`; protection counts only if its series is Active, pays the loan asset, outlasts the loan, and its oracle is healthy and unbreached. Health and liquidation ignore protection.
* **Liquidation:** seize `ceil(debt*(1+bonus)/price)` collateral (or all of it, paying `value/(1+bonus)`); any shortfall is later covered from the protection payout, with surplus returned to the borrower.
* **Synthetic payoff:** `f = clamp((v - lo)/(hi - lo), 0, 1)`; long receives `f*pot`, short `(1-f)*pot`.
* **Netting:** `net_i = received_i - paid_i`; only net debtors must hold balances; `sum_i net_i = 0` always.
* **Correlated tail:** one-factor Gaussian copula `x_i = sqrt(rho_i) Z + sqrt(1-rho_i) e_i`; default if `x_i < Phi^-1(p_i T)`; report EL, VaR99, ES99 and `capital = ES99 - EL` (`portfolio.py`).
* **Oracle:** median over fresh sources with quorum and spread limit; `DiverseOracle` collapses each declared data family to one vote before taking the median, and requires `minFamilies` distinct families.

## 6. Auction mechanism (Built)
Anyone submits an escrowed quote `(tranche, capacity, rateBps)` while the auction is open (max 128 quotes per tranche). After the end, anyone may finalize by supplying, per tranche, all quote indices sorted by `(rate asc, index asc)`. The contract verifies a complete, strictly increasing permutation (so a keeper cannot censor a cheaper quote), fills cheapest first, and clears at the **uniform marginal rate**. If any tranche is under-filled the series is cancelled and all escrow is refundable; if nobody finalizes, anyone can cancel after 7 days.

## 7. Smart-contract schemas (summary)
* `PrometheusMarket`: `Series{asset, oracle, specHash, state, auctionEnd, start, end, threshold, floor, maxPayout, sizes[3], rates[3], coverageSold, premiumPool, severity, payoutTotal, redeemable[3]}`; states `None, Auction, Active, Settled, Cancelled`; claims are ERC-1155 (protection, junior, mezzanine, senior).
* `CreditMarket`: pool shares, `Loan{borrower, status, collateral, pledgeId, principal, protSeries, protUnits, shortfall}`.
* `CollateralLedger`: `free[owner][token]`, `encumbered[owner][token]`, `Pledge{owner, pledgee, token, amount, ref, active}`.
* `IntentSettler`: `FillData{user, nonce, originChainId, originSettler, intent{inputToken, inputAmount, outputToken, outputAmount, recipient, destinationChainId}, fillDeadline}`; `orderId = keccak256(abi.encode(FillData))`; status `None, Open, Settled, Refunded`.
* `NettingSettlement`: EIP-712 `Obligation{payer, payee, token, amount, nonce, deadline}`.
* Events and full ABIs: `artifacts/` after `npx hardhat compile`, mirrored in `python/prometheus/abi/`.

## 8. Cross-chain architecture (Built, live)
1. **Open:** the user locks `inputToken` in the origin `IntentSettler` (`open`, or a signed `openFor` that any relayer can submit, so users need no gas and no registration).
2. **Fill:** any solver pays `outputToken` to the recipient on the destination chain from its own inventory (`fill`, paying the CCIP fee in native token).
3. **Message:** the destination settler sends `(orderId, solver)` through `IMessenger` (CCIP adapter, `GenericExtraArgsV3`, native fee).
4. **Settle:** the origin settler checks messenger identity, the trusted remote settler and the order's destination chain, then releases escrow minus the 0.30% fee to the solver. Unfilled orders refund after `fillDeadline + 1h`.
No pooled bridge exists: users are exposed to the messaging layer's finality, not to a bridge treasury. Each chain pair is trusted through a one-time bootstrap (`configureRemote` + `lock`), after which no privileged function exists.
Interoperability scope: any EVM chain with a CCIP lane (or another `IMessenger` adapter). Non-EVM chains are **Spec only** (`SOLANA_PORT.md`).

## 9. Security invariants
See `SECURITY.md` section 4 (seven invariants with the tests that exercise them) and the threat model in section 3.

## 10. Fee distribution (all immutable after deployment)
| Source | Rate | Recipient |
|---|---|---|
| Protection premiums (`PrometheusMarket`) | 10% of premium (`MARKET_FEE_BPS=1000`, max 20%) | `feeRecipient` via `collectFees`; the remaining 90% goes to tranches by `r_t*S_t` weights |
| Cross-chain transfers (`IntentSettler`) | 0.30% of input (`INTENT_FEE_BPS=30`, max 5%) | `feeRecipient`; the solver receives the other 99.7% |
| Synthetic pair minting | 0.10% (`SYNTH_FEE_BPS=10`, max 5%) | `feeRecipient` |
| Credit interest | 100% to lenders (no protocol fee) | pool shares |
| Netting | none | n/a |

## 11. Executable prototypes
`bash scripts/local_demo.sh` (two chains, five scenarios); `npx hardhat test` (45 tests); `cd python && python -m pytest` (17 tests); live runbook in `RUNBOOK.md`.

## 12. Known gaps
Independent audit, formal verification and legal review are not done. Production oracles, production tokens and economic parameters are not chosen (testnet uses mocks). Non-EVM chains, an off-chain PFAP transport and a dependency-crawling discovery agent are not implemented. See `SECURITY.md`, `LEGAL_BRIEF.md`.
