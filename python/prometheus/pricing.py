"""Underwriting pricing: tranche expected loss via Monte Carlo + capital / ops / model-risk loads.
   premium = EL + capital cost + operations + uncertainty (model-risk) premium.
   The auction discovers prices; this only produces a defensible *quote*, never a guarantee of the true probability."""
from __future__ import annotations
from dataclasses import dataclass
import numpy as np


@dataclass
class PricingModel:
    p_event_annual: float          # annual probability the covered event occurs
    sev_alpha: float = 2.0         # severity | event ~ Beta(alpha, beta) on [0,1] of coverage
    sev_beta: float = 3.0
    capital_cost: float = 0.04     # annual opportunity cost of locked collateral
    ops_bps: float = 10.0          # annual operating / gas cost load
    model_risk: float = 0.35       # multiplicative uncertainty load on expected loss
    paths: int = 200_000
    seed: int = 7


def tranche_expected_loss(sizes: list[int], years: float, m: PricingModel) -> list[float]:
    """E[loss]/size for each tranche over the horizon, assuming coverage fully sold."""
    rng = np.random.default_rng(m.seed)
    total = float(sum(sizes))
    p = 1.0 - np.exp(-m.p_event_annual * years)
    occurs = rng.random(m.paths) < p
    sev = rng.beta(m.sev_alpha, m.sev_beta, m.paths) * occurs
    loss = sev * total
    out, attach = [], 0.0
    for s in sizes:
        if s == 0:
            out.append(0.0)
        else:
            out.append(float(np.clip(loss - attach, 0.0, s).mean() / s))
        attach += s
    return out


def tranche_rates_bps(sizes: list[int], seconds: int, m: PricingModel) -> list[int]:
    """Annualised premium (bps of tranche collateral) each tranche should demand."""
    years = seconds / (365 * 86400)
    els = tranche_expected_loss(sizes, years, m)
    rates = []
    for el in els:
        annual_el = el / years if years > 0 else 0.0
        r = annual_el * (1.0 + m.model_risk) + m.capital_cost + m.ops_bps / 1e4
        rates.append(int(min(10_000, np.ceil(r * 1e4))))
    return rates


def expected_premium(sizes: list[int], rates_bps: list[int], seconds: int) -> float:
    w = sum(r * s for r, s in zip(rates_bps, sizes))
    return w / 1e4 * seconds / (365 * 86400)
