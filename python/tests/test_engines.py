import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).parent.parent))
import pytest
from prometheus.liquidity import Offer, best_package, total_cost_bps
from prometheus.allocator import Mandate, Opportunity, allocate, verify
from prometheus.portfolio import Exposure, summarize, eligible_protection_value
from prometheus.netting import Obligation, net


def test_liquidity_prefers_total_cost_not_headline_rate():
    A = Offer("A", "c1", "usdc", 10_000_000, 550, frozenset({"eth"}))
    B = Offer("B", "c1", "usdc", 10_000_000, 520, frozenset({"btc"}))           # cheapest rate but wrong collateral
    C = Offer("C", "c2", "usdc", 10_000_000, 570, frozenset({"eth"}), hedge_cost_bps=-0.0 + 5)
    D = Offer("D", "c2", "usdc", 4_000_000, 500, frozenset({"eth"}), settlement_risk_bps=60)  # cheap rate, expensive settlement
    p = best_package([A, B, C, D], "usdc", 10_000_000, 90, "eth")
    assert p["fills"][0][0] == "A" and len(p["fills"]) == 1
    p2 = best_package([A, B, C, D], "usdc", 14_000_000, 90, "eth")      # must split
    assert sum(f[2] for f in p2["fills"]) == 14_000_000
    with pytest.raises(ValueError):
        best_package([A], "usdc", 99_000_000, 90, "eth")


def test_allocator_respects_every_mandate_limit():
    m = Mandate(capital=1_000_000, allowed_chains={"eth", "base"}, allowed_risk_classes={"stable", "lst"}, min_return_bps=200)
    opps = [Opportunity("a", "eth", "v1", "stable", 600, 90, 900_000, 0.02), Opportunity("b", "base", "v2", "lst", 900, 60, 900_000, 0.08),
            Opportunity("c", "sol", "v3", "stable", 5000, 30, 10**9, 0.01),          # chain not allowed
            Opportunity("d", "eth", "v4", "bridge", 5000, 30, 10**9, 0.01),          # class not allowed
            Opportunity("e", "eth", "v5", "stable", 100, 30, 10**9, 0.01)]           # return too low
    out = allocate(m, opps)
    assert {o.id for o, _ in out} <= {"a", "b"}
    verify(m, out)
    assert max(a for _, a in out) <= 400_000                                         # venue cap
    with pytest.raises(ValueError):
        verify(m, [(opps[0], 900_000)])                                              # tampered allocation rejected


def test_correlation_fattens_the_tail_and_sizes_capital():
    base = [Exposure(f"r{i}", 1_000_000, 0.03, 1.0, 0.0) for i in range(6)]
    corr = [Exposure(f"r{i}", 1_000_000, 0.03, 1.0, 0.6) for i in range(6)]
    a, b = summarize(base), summarize(corr)
    assert abs(a["joint"]["EL"] - b["joint"]["EL"]) / a["joint"]["EL"] < 0.15        # same expected loss ...
    assert b["joint"]["ES99"] > 1.5 * a["joint"]["ES99"]                             # ... much worse tail
    assert b["tail_multiplier"] > 1.4 and b["capital_charge"] > a["capital_charge"]
    assert b["max_possible_loss"] == 6_000_000


def test_protection_value_mirrors_contract_rules():
    assert eligible_protection_value(50_000, 3000, 200, 100, True) == 35_000
    assert eligible_protection_value(50_000, 3000, 50, 100, True) == 0            # matures before the loan
    assert eligible_protection_value(50_000, 3000, 200, 100, False) == 0


def test_netting_conserves_positions_and_cuts_gross():
    obs = [Obligation("A", "B", "usdc", 100), Obligation("B", "C", "usdc", 100), Obligation("C", "A", "usdc", 90),
           Obligation("A", "C", "dai", 5)]
    r = net(obs)
    assert r["gross"]["usdc"] == 290 and r["net"]["usdc"] == 10 and r["reduction"]["usdc"] > 0.9
    pos = {}
    for o in obs: pos[o.payer] = pos.get(o.payer, 0) - o.amount if o.token == "usdc" else pos.get(o.payer, 0); pos[o.payee] = pos.get(o.payee, 0) + o.amount if o.token == "usdc" else pos.get(o.payee, 0)
    after = {}
    for t in r["transfers"]:
        if t.token == "usdc": after[t.payer] = after.get(t.payer, 0) - t.amount; after[t.payee] = after.get(t.payee, 0) + t.amount
    assert all(after.get(k, 0) == v for k, v in pos.items() if v or after.get(k))
    with pytest.raises(ValueError):
        net([Obligation("A", "A", "usdc", 1)])


def test_discovery_zscore_and_proposals_flag_unsafe_oracles():
    from prometheus.discovery import zscore, RiskDiscovery
    assert zscore([1.0] * 4, 0.5) == 0.0                       # not enough history -> no signal
    assert zscore([1, 1.01, 0.99, 1, 1.0, 1.01], 0.8) < -10    # sharp deviation is flagged
    from prometheus import prism
    s = prism.example_lst_depeg(1000, 1, 90); s["event"]["threshold"] = 1800.0; s["payout"]["floor_ratio"] = 1500.0
    assert prism.validate(s) == []                              # price-type thresholds above 2 are now allowed
    s["resolution"]["minimum_sources"] = 1
    assert prism.validate(s)                                    # but a 1-source oracle is still reported


def test_independence_catches_disguised_single_source():
    import numpy as np
    from prometheus.independence import assess, median_manipulation_cost
    rng = np.random.default_rng(3)
    base = 1 + np.cumsum(rng.normal(0, 0.002, 400))
    indep = {f"f{i}": 1 + np.cumsum(rng.normal(0, 0.002, 400)) + 0.0 for i in range(4)}
    good = assess(indep, required_effective=3.0)
    assert good.ok and good.n_effective > 3.0
    copies = {"a": base, "b": base * 1.0001, "c": base + rng.normal(0, 1e-6, 400), "d": 1 + np.cumsum(rng.normal(0, 0.002, 400))}
    bad = assess(copies, required_effective=3.0)
    assert not bad.ok and bad.n_effective < 2.5 and len(bad.suspicious_pairs) >= 3
    delayed = {"leader": base, "follower": np.concatenate([[base[0]] * 2, base[:-2]]) * 1.0003, "other": indep["f0"]}
    assert any("copies" in r for r in assess(delayed).reasons)
    assert median_manipulation_cost([1e6, 2e6, 5e6], 10) == 10 * 1e6 + 10 * 2e6   # must buy a majority (2 of 3 cheapest)
    v = assess(indep, depths=[5e5, 5e5, 5e5, 5e5], min_manipulation_cost_usd=1e8)
    assert not v.ok and any("cost to move median" in r for r in v.reasons)


def test_denylist_blocks_counterparties():
    from prometheus.policy import Limits, PolicyViolation, check
    lim = Limits(100, 100, allowed_assets={"0xabc"}, denylist={"0xbad"})
    check(lim, asset="0xabc", amount=1, current_exposure=0, counterparties=("0xgood",))
    with pytest.raises(PolicyViolation):
        check(lim, asset="0xabc", amount=1, current_exposure=0, counterparties=("0xGOOD", "0xBAD"))
