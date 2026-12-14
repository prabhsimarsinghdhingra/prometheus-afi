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
