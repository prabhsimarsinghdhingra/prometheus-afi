"""Engine 01/11: automatic risk discovery. Reads live on-chain state, finds concentrated exposure that has a measurable
oracle, and drafts PRISM protection proposals. Proposals are DRAFTS: each is run through the deterministic validator and
flagged with every issue found (e.g. an oracle with fewer than 2 live sources is reported, never silently accepted).
Nothing is originated unless `auto_originate` is enabled AND the proposal is fully valid."""
from __future__ import annotations
from collections import defaultdict
from dataclasses import dataclass, field
from statistics import mean, pstdev
from . import prism


def zscore(history: list[float], latest: float) -> float:
    if len(history) < 5:
        return 0.0
    sd = pstdev(history)
    return 0.0 if sd == 0 else (latest - mean(history)) / sd


@dataclass
class Proposal:
    asset: str
    exposure_units: int
    exposure_value: int
    oracle: str
    ratio: float
    spec: dict
    rationale: str
    anomaly_z: float
    issues: list[str] = field(default_factory=list)

    @property
    def valid(self) -> bool:
        return not self.issues


class RiskDiscovery:
    def __init__(self, chain, payout_asset: str, oracles: dict[str, str], min_exposure_value: int, coverage_frac: float = 0.5,
                 threshold_drop: float = 0.05, floor_drop: float = 0.20, days: int = 90):
        self.c, self.payout_asset = chain, payout_asset
        self.oracles = {k.lower(): v for k, v in oracles.items()}   # collateral token -> price/ratio oracle
        self.min_value, self.cov, self.td, self.fd, self.days = min_exposure_value, coverage_frac, threshold_drop, floor_drop, days
        self.history: dict[str, list[float]] = defaultdict(list)

    def exposures(self) -> dict[str, int]:
        """Active pledged collateral by token, read straight from the CollateralLedger (authoritative encumbrance records)."""
        led = self.c.contract("CollateralLedger", self.c.dep["ledger"])
        tot: dict[str, int] = defaultdict(int)
        for i in range(1, led.functions.pledgeCount().call() + 1):
            owner, pledgee, token, amount, ref, active = led.functions.pledges(i).call()
            if active:
                tot[token.lower()] += amount
        return dict(tot)

    def propose(self) -> list[Proposal]:
        out = []
        for token, units in self.exposures().items():
            oracle_addr = self.oracles.get(token)
            if not oracle_addr:
                continue
            o = self.c.contract("MultiSourceOracle", oracle_addr)
            valid, r = o.functions.read().call()
            if not valid:
                continue
            ratio = r / 1e18
            value = int(units * ratio)
            self.history[token].append(ratio)
            if value < self.min_value:
                continue
            spec = prism.example_lst_depeg(int(value * self.cov), self.c.now(), self.days)
            spec["underlying"] = {"asset": token, "reference": "PRICE_ORACLE"}
            spec["event"]["threshold"] = round(ratio * (1 - self.td), 9)
            spec["payout"]["floor_ratio"] = round(ratio * (1 - self.fd), 9)
            spec["payout"]["currency"] = self.payout_asset
            spec["capital"]["collateral_asset"] = self.payout_asset
            # what the ORACLE actually guarantees on-chain, not what we would like it to guarantee
            spec["resolution"]["minimum_sources"] = int(o.functions.minSources().call())
            z = zscore(self.history[token][:-1], ratio)
            out.append(Proposal(token, units, value, oracle_addr, ratio, spec,
                                f"${value/1e6:,.0f} of {token[:10]}.. is pledged as collateral; protecting {self.cov:.0%} against a "
                                f"{self.td:.0%} drop (full severity at {self.fd:.0%}). Current ratio z-score {z:+.2f}.",
                                z, prism.validate(spec)))
        return out

    def auto_originate(self, originator, proposals: list[Proposal]) -> list[int]:
        ids = []
        for p in proposals:
            if p.valid and not self.c.registry.functions.exists(prism.spec_hash(p.spec)).call():
                ids.append(originator.originate(p.spec, self.payout_asset, p.oracle))
        return ids
