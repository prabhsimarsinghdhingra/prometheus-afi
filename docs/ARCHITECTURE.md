# Architecture, invariants, trust assumptions

## Three layers
1. Intelligence (off-chain, probabilistic): `pricing.py`, agents, `riskgraph.py`.
2. Verification (deterministic): `policy.py` hard limits; on-chain checks (ordering proof, oracle quorum, caps).
3. Execution (on-chain): `PrometheusMarket`, `IntentSettler`, `MandateAccount`.
AI output never moves funds directly: it is filtered by policy, signed by a key that may itself be bounded by a `MandateAccount`, and validated again by contracts.

## Market invariants (tested in test/Market.test.js)
* maxPayout == sum(tranche sizes); coverage sold <= maxPayout; payout <= coverage sold.
* Losses allocate junior -> mezz -> senior; sum(tranche losses) == payout (capital is allocated, never multiplied).
* After every claim the contract holds only the accrued protocol fee plus rounding dust.
* Auction ordering must be a strictly sorted permutation of ALL quotes, so a keeper cannot censor a cheaper quote.
* An under-filled tranche cancels the series; anyone can cancel a stale auction after 7 days; funds are never trapped.
* No admin, no upgrade, no pause in market/registry/oracle. Collateral is idle (never lent), so payouts are liquid.
* Adverse selection guard: no new cover while the oracle is breached/invalid or a breach is being observed.

## Intent settler invariants (test/Intent.test.js)
* Escrow leaves only by (a) a message from the configured messenger AND trusted remote settler for the order's destination chain, or (b) refund after fillDeadline + grace.
* Each order settles at most once; replayed messages revert.
* Remotes are set once by the deployer then `lock()`ed; afterwards no privileged function exists.

## Known limitations (read before extending)
* Oracle "independence" of N feeds is not provable on-chain. Spread check can mark a genuine violent depeg as invalid; tune `maxSpreadBps`.
* A breach pays only if someone calls `poke` during the breach (keepers are permissionless but must run; add tips for production).
* A solver that fills near the deadline carries message-latency risk (grace period mitigates, does not remove).
* Fee-on-transfer / rebasing tokens are rejected. Native ETH is not supported as input/output.
* CCIP router addresses and selectors in `config/chains.json` must be re-verified against Chainlink's directory.
* Legal: protection/derivative products may be regulated in your jurisdiction. Get advice before offering them.

## Credit, ledger and synthetic invariants (test/Extended.test.js)
* Ledger: pledged amount can never exceed free balance; only the pledgee releases/seizes; pledging for an owner needs their opt-in.
* Credit: debt at maturity <= min(collateral value * LTV + haircut protection credit, collateral value * hard cap). Protection counts only if its series is Active, pays the loan asset, outlasts the loan and its oracle is healthy and unbreached. Health checks ignore protection.
* Credit default order: collateral liquidation -> protection payout (`coverShortfall`) -> lender loss. Protection surplus goes to the borrower.
* Credit limits: single fixed-rate pool, price from a MultiSourceOracle (a bad oracle is the main risk), no partial repayment, protection tokens stay in the contract if the series settles with zero payout after a shortfall.
* Synthetic: LONG + SHORT supply is always equal and equals the pot; payouts sum to the pot; oracle failure falls back to 50/50 after 7 days. Settlement uses the oracle value at the time `settle` is called, so use a manipulation-resistant oracle (TWAP/median).

## Netting, policy, discovery
* NettingSettlement: obligations are payer-signed (EIP-712), single token per batch, nonce-protected, deadline-bound. Only NET debtors must hold balance; any underfunded net debtor reverts the whole batch (atomic). No trusted netter: anyone may submit a batch.
* ExposureLimitPolicy: deny-by-default limits on total, per asset and per oracle (common cause), enforced inside MandateAccount.execute for submitQuote calls; exposure is released after a series is Settled/Cancelled. Policy only governs the market target; keep the mandate's allowed targets minimal.
* Discovery: proposals are drafts validated deterministically; `minimum_sources` is taken from what the oracle actually enforces, so weak oracles surface as issues.
* Randomised test (test/Fuzz.test.js) checks exact conservation of funds (including protocol fees) and bounded dust across 40 random series. It is not a substitute for formal verification.
