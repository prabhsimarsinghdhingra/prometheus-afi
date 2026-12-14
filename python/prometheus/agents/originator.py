"""Risk-originating agent: turns a PRISM spec into a registered instrument and an open underwriting auction."""
from __future__ import annotations
import json
from .. import prism
from ..chain import Chain


class Originator:
    def __init__(self, chain: Chain):
        self.c = chain

    def originate(self, spec: dict, asset: str, oracle: str, uri: str = "inline", tranche_weights=(10, 20, 70), auction_duration=3600) -> int:
        errs = prism.validate(spec)
        if errs:
            raise ValueError(f"invalid PRISM spec: {errs}")
        h = prism.spec_hash(spec)
        if not self.c.registry.functions.exists(h).call():
            self.c.send(self.c.registry.functions.register(h, uri if uri != "inline" else "data:application/json," + json.dumps(spec, separators=(",", ":"))))
        p = prism.to_market_params(spec, asset, oracle, tranche_weights, auction_duration)
        tup = (p["asset"], p["oracle"], p["specHash"], p["sizes"], p["threshold"], p["floor"], p["observation"], p["auctionDuration"], p["coverageDuration"])
        self.c.send(self.c.market.functions.createSeries(tup))
        return self.c.market.functions.seriesCount().call()
