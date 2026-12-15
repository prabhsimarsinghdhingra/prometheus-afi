"""Deterministic verification layer. AI may *propose*; these hard limits *dispose*. An LLM/agent can never override them."""
from __future__ import annotations
from dataclasses import dataclass, field


class PolicyViolation(Exception):
    pass


@dataclass
class Limits:
    max_per_action: int                      # base units
    max_total_exposure: int                  # base units across all open positions
    min_rate_bps: int = 0
    allowed_assets: set[str] = field(default_factory=set)   # lowercase addresses; empty = deny all
    min_seconds_to_deadline: int = 120
    max_fee_overpay_bps: int = 2500
    denylist: set[str] = field(default_factory=set)         # lowercase addresses the OPERATOR refuses to serve (e.g. sanctions lists)


def check(limits: Limits, *, asset: str, amount: int, current_exposure: int, rate_bps: int | None = None, seconds_to_deadline: int | None = None,
          counterparties: tuple[str, ...] = ()):
    """`counterparties`: every address this action pays or benefits (user, recipient...). The protocol is permissionless;
    an agent OPERATOR decides who it will transact with and can enforce its own compliance list here."""
    for a in counterparties:
        if a.lower() in limits.denylist:
            raise PolicyViolation(f"counterparty {a} is on the operator denylist")
    if asset.lower() not in limits.allowed_assets:
        raise PolicyViolation(f"asset {asset} not allow-listed")
    if amount <= 0 or amount > limits.max_per_action:
        raise PolicyViolation(f"amount {amount} exceeds per-action cap {limits.max_per_action}")
    if current_exposure + amount > limits.max_total_exposure:
        raise PolicyViolation("total exposure cap would be exceeded")
    if rate_bps is not None and rate_bps < limits.min_rate_bps:
        raise PolicyViolation("rate below floor")
    if seconds_to_deadline is not None and seconds_to_deadline < limits.min_seconds_to_deadline:
        raise PolicyViolation("too close to deadline")
