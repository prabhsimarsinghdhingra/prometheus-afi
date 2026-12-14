"""Engine 12 / Systemic Risk Engine: correlated joint-tail loss via a one-factor Gaussian copula.
Shows why six 'independent' protection policies can fail together, and sizes capital for the joint tail."""
from __future__ import annotations
from dataclasses import dataclass
from statistics import NormalDist
import numpy as np


@dataclass
class Exposure:
    name: str
    notional: float
    p_annual: float          # annual probability of the covered event
    severity: float = 1.0    # loss given event as a fraction of notional
    loading: float = 0.0     # correlation to the systemic factor, in [0,1) (common oracle / bridge / stablecoin ...)


def simulate(exposures: list[Exposure], years: float = 1.0, paths: int = 200_000, seed: int = 11) -> np.ndarray:
    rng = np.random.default_rng(seed)
    z = rng.standard_normal(paths)
    nd = NormalDist()
    loss = np.zeros(paths)
    for e in exposures:
        thr = nd.inv_cdf(min(max(1 - np.exp(-e.p_annual * years), 1e-12), 1 - 1e-12))
        x = np.sqrt(e.loading) * z + np.sqrt(1 - e.loading) * rng.standard_normal(paths)
        loss += (x < thr) * e.notional * e.severity
    return loss


def summarize(exposures: list[Exposure], years: float = 1.0, q: float = 0.99, **kw) -> dict:
    joint = simulate(exposures, years, **kw)
    indep = simulate([Exposure(e.name, e.notional, e.p_annual, e.severity, 0.0) for e in exposures], years, **kw)
    def stats(l):
        v = float(np.quantile(l, q)); tail = l[l >= v]
        return {"EL": float(l.mean()), f"VaR{int(q*100)}": v, f"ES{int(q*100)}": float(tail.mean()) if len(tail) else v}
    j, i = stats(joint), stats(indep)
    return {"joint": j, "independent": i,
            "tail_multiplier": j[f"ES{int(q*100)}"] / max(i[f"ES{int(q*100)}"], 1e-9),
            "capital_charge": j[f"ES{int(q*100)}"] - j["EL"],          # capital needed beyond expected loss
            "max_possible_loss": sum(e.notional * e.severity for e in exposures)}


def eligible_protection_value(units: float, haircut_bps: int, series_end: int, loan_maturity: int, healthy: bool) -> float:
    """Mirror of CreditMarket.protectionCredit so agents can pre-compute capacity off-chain."""
    if not healthy or series_end < loan_maturity:
        return 0.0
    return units * (10_000 - haircut_bps) / 10_000
