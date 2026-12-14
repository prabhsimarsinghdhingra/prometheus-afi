"""Engine 10: mandate-driven capital allocation. The owner's mandate is law: `allocate` proposes, `verify` enforces
(independently, deterministically). Nothing here guarantees returns; it only optimises within hard limits."""
from __future__ import annotations
from dataclasses import dataclass, field


@dataclass
class Mandate:
    capital: int
    max_per_venue_frac: float = 0.4
    max_per_risk_class_frac: float = 0.6
    max_duration_days: int = 120
    min_return_bps: float = 0.0           # annualised, net of expected loss
    allowed_chains: set = field(default_factory=set)
    allowed_risk_classes: set = field(default_factory=set)
    risk_budget: float = 0.05             # max sum(amount*risk_score)/capital  (risk_score in [0,1])


@dataclass
class Opportunity:
    id: str
    chain: str
    venue: str
    risk_class: str
    net_return_bps: float
    duration_days: int
    capacity: int
    risk_score: float


def eligible(m: Mandate, o: Opportunity) -> bool:
    return (o.chain in m.allowed_chains and o.risk_class in m.allowed_risk_classes and o.duration_days <= m.max_duration_days
            and o.net_return_bps >= m.min_return_bps and 0 <= o.risk_score <= 1)


def allocate(m: Mandate, opps: list[Opportunity]) -> list[tuple[Opportunity, int]]:
    ranked = sorted([o for o in opps if eligible(m, o)], key=lambda o: o.net_return_bps / max(o.risk_score, 1e-3), reverse=True)
    left, risk_used, by_venue, by_class, out = m.capital, 0.0, {}, {}, []
    for o in ranked:
        room_v = int(m.capital * m.max_per_venue_frac) - by_venue.get(o.venue, 0)
        room_c = int(m.capital * m.max_per_risk_class_frac) - by_class.get(o.risk_class, 0)
        room_r = int((m.risk_budget * m.capital - risk_used) / o.risk_score) if o.risk_score > 0 else left
        amt = max(0, min(o.capacity, left, room_v, room_c, room_r))
        if amt == 0:
            continue
        out.append((o, amt)); left -= amt; risk_used += amt * o.risk_score
        by_venue[o.venue] = by_venue.get(o.venue, 0) + amt
        by_class[o.risk_class] = by_class.get(o.risk_class, 0) + amt
    verify(m, out)
    return out


def verify(m: Mandate, allocs: list[tuple[Opportunity, int]]) -> None:
    """Independent enforcement layer: raises if ANY mandate constraint is violated."""
    tot = sum(a for _, a in allocs)
    if tot > m.capital:
        raise ValueError("over capital")
    v, c, risk = {}, {}, 0.0
    for o, a in allocs:
        if not eligible(m, o) or a > o.capacity or a < 0:
            raise ValueError(f"ineligible allocation {o.id}")
        v[o.venue] = v.get(o.venue, 0) + a; c[o.risk_class] = c.get(o.risk_class, 0) + a; risk += a * o.risk_score
    if any(x > m.capital * m.max_per_venue_frac + 1 for x in v.values()): raise ValueError("venue cap")
    if any(x > m.capital * m.max_per_risk_class_frac + 1 for x in c.values()): raise ValueError("risk-class cap")
    if risk > m.risk_budget * m.capital + 1: raise ValueError("risk budget")
