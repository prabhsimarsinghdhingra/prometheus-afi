"""Oracle independence analysis. On-chain code cannot prove that N feeds are independent; this measures the evidence.
Inputs are time-aligned price/ratio histories per feed (e.g. exported from feed update events). Outputs:
  * return-correlation matrix and the pairs that look like one upstream source,
  * effective number of independent sources N_eff (participation ratio of the correlation eigenvalues),
  * lead-lag copying (a follower that replays a leader's moves a few steps later),
  * identical-value rate (feeds that print the same number),
  * cost to manipulate the median, from per-source liquidity depth.
`assess` returns a verdict with machine-readable reasons so an originator can refuse or down-weight a market."""
from __future__ import annotations
from dataclasses import dataclass, field
import numpy as np


def returns(series: np.ndarray) -> np.ndarray:
    s = np.asarray(series, dtype=float)
    return np.diff(s) / s[:-1]


def corr_matrix(hist: dict[str, np.ndarray]) -> tuple[list[str], np.ndarray]:
    names = list(hist)
    R = np.vstack([returns(hist[n]) for n in names])
    C = np.corrcoef(R)
    return names, np.nan_to_num(C, nan=1.0)   # a flat-lined feed has undefined correlation: treat as fully dependent / suspicious


def effective_sources(C: np.ndarray) -> float:
    """Participation ratio (sum λ)^2 / sum λ^2. 6 copies of one signal -> ~1; 6 independent signals -> ~6."""
    lam = np.clip(np.linalg.eigvalsh(C), 0, None)
    return float(lam.sum() ** 2 / (lam ** 2).sum())


def lead_lag(a: np.ndarray, b: np.ndarray, max_lag: int = 5) -> tuple[int, float]:
    """Lag (in steps) at which b best copies a's returns, and the correlation there. lag>0: b follows a."""
    ra, rb = returns(a), returns(b)
    best = (0, float(np.corrcoef(ra, rb)[0, 1]))
    for lag in range(1, max_lag + 1):
        for sign, (x, y) in ((1, (ra[:-lag], rb[lag:])), (-1, (rb[:-lag], ra[lag:]))):
            c = float(np.corrcoef(x, y)[0, 1])
            if abs(c) > abs(best[1]):
                best = (sign * lag, c)
    return best


def identical_rate(a: np.ndarray, b: np.ndarray, tol_bps: float = 1.0) -> float:
    a, b = np.asarray(a, float), np.asarray(b, float)
    return float(np.mean(np.abs(a - b) / a * 1e4 <= tol_bps))


def median_manipulation_cost(depth_usd_per_1pct: list[float], target_move_pct: float) -> float:
    """Cheapest way to drag the MEDIAN by target_move_pct: you must move a majority of sources (ceil(n/2) cheapest)."""
    k = len(depth_usd_per_1pct) // 2 + 1
    return float(sum(sorted(d * target_move_pct for d in depth_usd_per_1pct)[:k]))


@dataclass
class Verdict:
    ok: bool
    n_sources: int
    n_effective: float
    reasons: list[str] = field(default_factory=list)
    suspicious_pairs: list[tuple[str, str, float]] = field(default_factory=list)
    manipulation_cost_usd: float | None = None


def assess(hist: dict[str, np.ndarray], required_effective: float = 2.0, corr_flag: float = 0.95, depths: list[float] | None = None,
           target_move_pct: float = 10.0, min_manipulation_cost_usd: float | None = None, families: dict[str, str] | None = None) -> Verdict:
    names, C = corr_matrix(hist)
    neff = effective_sources(C)
    reasons, pairs = [], []
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            if C[i, j] >= corr_flag:
                pairs.append((names[i], names[j], float(C[i, j])))
            lag, lc = lead_lag(hist[names[i]], hist[names[j]])
            if lag != 0 and abs(lc) >= corr_flag and abs(C[i, j]) < corr_flag:
                reasons.append(f"{names[j] if lag > 0 else names[i]} copies {names[i] if lag > 0 else names[j]} with a {abs(lag)}-step delay (corr {lc:.2f})")
            if identical_rate(hist[names[i]], hist[names[j]]) > 0.9:
                reasons.append(f"{names[i]} and {names[j]} print the same value >90% of the time")
    if pairs:
        reasons += [f"{a} and {b} move together (corr {c:.3f}): likely a shared upstream" for a, b, c in pairs]
    if neff < required_effective:
        reasons.append(f"effective independent sources {neff:.2f} < required {required_effective}")
    if families:
        fams = {families[n] for n in names if n in families}
        if len(fams) < required_effective:
            reasons.append(f"only {len(fams)} declared data families")
    cost = None
    if depths is not None:
        cost = median_manipulation_cost(depths, target_move_pct)
        if min_manipulation_cost_usd is not None and cost < min_manipulation_cost_usd:
            reasons.append(f"cost to move median {target_move_pct}% is ${cost:,.0f} < required ${min_manipulation_cost_usd:,.0f}")
    return Verdict(ok=not reasons, n_sources=len(names), n_effective=neff, reasons=reasons, suspicious_pairs=pairs, manipulation_cost_usd=cost)
