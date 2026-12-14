import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).parent.parent))
import pytest
from prometheus import prism
from prometheus.pricing import PricingModel, tranche_rates_bps, tranche_expected_loss
from prometheus.policy import Limits, PolicyViolation, check
from prometheus.riskgraph import RiskGraph, Edge

SPEC = lambda: prism.example_lst_depeg(100_000_000_000, 1_800_000_000, 90)


def test_hash_is_canonical_and_deterministic():
    a, b = SPEC(), dict(reversed(list(SPEC().items())))
    assert prism.spec_hash(a) == prism.spec_hash(b)           # key order must not matter
    c = SPEC(); c["event"]["threshold"] = 0.94
    assert prism.spec_hash(a) != prism.spec_hash(c)           # any economic change changes identity
    assert len(prism.spec_hash(a)) == 32


def test_validation_catches_unsafe_specs():
    s = SPEC(); s["capital"]["collateralisation"] = "FRACTIONAL"
    assert any("FULL" in e for e in prism.validate(s))
    s = SPEC(); s["payout"]["floor_ratio"] = 0.99
    assert prism.validate(s)
    s = SPEC(); s["resolution"]["minimum_sources"] = 1
    assert prism.validate(s)
    assert prism.validate(SPEC()) == []


def test_market_params_sizes_sum_exactly():
    p = prism.to_market_params(SPEC(), "0x" + "11" * 20, "0x" + "22" * 20, (10, 20, 70))
    assert sum(p["sizes"]) == 100_000_000_000
    assert p["threshold"] == 95 * 10**16 and p["floor"] == 80 * 10**16 and p["coverageDuration"] == 90 * 86400


def test_pricing_monotone_in_risk_and_subordination():
    sizes = [10_000, 20_000, 70_000]
    r = tranche_rates_bps(sizes, 90 * 86400, PricingModel(0.05))
    assert r[0] >= r[1] >= r[2]                               # junior demands the most
    hi = tranche_rates_bps(sizes, 90 * 86400, PricingModel(0.20))
    assert all(h >= l for h, l in zip(hi, r))                 # riskier world -> higher prices
    el = tranche_expected_loss(sizes, 0.25, PricingModel(0.05))
    assert el[0] > el[1] > el[2] >= 0


def test_policy_is_a_hard_wall():
    lim = Limits(max_per_action=100, max_total_exposure=150, min_rate_bps=50, allowed_assets={"0xabc"})
    check(lim, asset="0xABC", amount=100, current_exposure=0, rate_bps=60)
    for kw in [dict(asset="0xdef", amount=1, current_exposure=0), dict(asset="0xabc", amount=101, current_exposure=0),
               dict(asset="0xabc", amount=100, current_exposure=100), dict(asset="0xabc", amount=1, current_exposure=0, rate_bps=10),
               dict(asset="0xabc", amount=1, current_exposure=0, seconds_to_deadline=5)]:
        with pytest.raises(PolicyViolation):
            check(lim, **kw)


def test_risk_graph_ignores_inferred_edges_by_default():
    g = RiskGraph()
    g.add(Edge("oracleE", "lstC", "PRICES", "OBSERVED", notional=5))
    g.add(Edge("lstC", "lendingB", "COLLATERAL_OF", "OBSERVED", notional=500))
    g.add(Edge("lendingB", "vaultG", "GUESS", "INFERRED", 0.4, notional=99))
    d = g.downstream("oracleE")
    assert set(d) == {"lstC", "lendingB"} and "vaultG" not in d
    assert "vaultG" in g.downstream("oracleE", include_inferred=True)
    assert g.concentration(["oracleE"])["oracleE"] == 5 + 505
