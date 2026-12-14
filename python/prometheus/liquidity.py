"""Engine 04: liquidity & financing discovery. Reads capacity/rates from on-chain venues, then picks the cheapest
*total-cost* package (rate + fees + hedge + settlement risk + collateral carry), splitting across venues if needed."""
from __future__ import annotations
from dataclasses import dataclass


@dataclass
class Offer:
    venue: str
    chain: str
    asset: str
    capacity: int                 # base units available
    rate_bps: float               # annualised borrow rate
    collateral_assets: frozenset  # accepted collateral (lowercase addresses)
    fixed_fee_bps: float = 0.0
    hedge_cost_bps: float = 0.0   # one-off cost of required protection/hedge over the tenor
    settlement_risk_bps: float = 0.0
    collateral_carry_bps: float = 0.0  # annualised opportunity cost of locking collateral


def total_cost_bps(o: Offer, tenor_days: int) -> float:
    t = tenor_days / 365
    return (o.rate_bps + o.collateral_carry_bps) * t + o.fixed_fee_bps + o.hedge_cost_bps + o.settlement_risk_bps


def best_package(offers: list[Offer], asset: str, amount: int, tenor_days: int, collateral: str, max_venues: int = 3) -> dict:
    ok = [o for o in offers if o.asset.lower() == asset.lower() and collateral.lower() in o.collateral_assets and o.capacity > 0]
    ok.sort(key=lambda o: total_cost_bps(o, tenor_days))
    fills, remaining = [], amount
    for o in ok[:max_venues]:
        take = min(o.capacity, remaining)
        fills.append((o, take))
        remaining -= take
        if remaining == 0:
            break
    if remaining > 0:
        raise ValueError(f"insufficient accepted liquidity: short by {remaining}")
    blended = sum(total_cost_bps(o, tenor_days) * a for o, a in fills) / amount
    return {"fills": [(o.venue, o.chain, a, total_cost_bps(o, tenor_days)) for o, a in fills], "blended_cost_bps": blended}


class CreditMarketAdapter:
    """Builds an Offer from a deployed CreditMarket (capacity = idle cash, rate = fixed pool rate)."""
    def __init__(self, chain, address: str, carry_bps: float = 0.0, hedge_cost_bps: float = 0.0):
        self.c, self.addr, self.carry, self.hedge = chain, address, carry_bps, hedge_cost_bps

    def offer(self) -> Offer:
        m = self.c.contract("CreditMarket", self.addr)
        cap = m.functions.totalAssets().call() - m.functions.lent().call()
        return Offer(venue=f"credit:{self.addr[:8]}", chain=self.c.name, asset=m.functions.loanAsset().call(), capacity=cap,
                     rate_bps=m.functions.rateBps().call(), collateral_assets=frozenset({m.functions.collateralAsset().call().lower()}),
                     collateral_carry_bps=self.carry, hedge_cost_bps=self.hedge)


def scan(adapters) -> list[Offer]:
    return [a.offer() for a in adapters]
