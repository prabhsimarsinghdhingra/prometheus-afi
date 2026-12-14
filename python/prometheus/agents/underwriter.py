"""Underwriter agent: competes in tranche auctions. Reasoning/pricing is off-chain and probabilistic;
every action passes the deterministic policy layer, and capital only ever moves via the audited market contract.
Works from a plain EOA or (recommended) from a MandateAccount that hard-limits what the agent key can do."""
from __future__ import annotations
import logging
from ..chain import Chain
from ..pricing import PricingModel, tranche_rates_bps
from ..policy import Limits, PolicyViolation, check

log = logging.getLogger("underwriter")


class Underwriter:
    def __init__(self, chain: Chain, tranche: int, model: PricingModel, limits: Limits, capacity_per_series: int,
                 edge_bps: int = 0, mandate_account: str | None = None):
        self.c, self.tranche, self.model, self.limits = chain, tranche, model, limits
        self.cap, self.edge, self.acct = capacity_per_series, edge_bps, mandate_account
        self.quoted: set[int] = set()
        self.exposure = 0

    @property
    def holder(self) -> str:
        return self.acct or self.c.address

    def _send_quote(self, s, sid, rate):
        m = self.c.market
        token = self.c.erc20(s["asset"])
        if self.acct:
            a = self.c.contract("MandateAccount", self.acct)
            self.c.send(a.functions.approveToken(token.address, m.address, self.cap))
            data = Chain.encode(m, "submitQuote", [sid, self.tranche, self.cap, rate])
            self.c.send(a.functions.execute(m.address, data))
        else:
            if token.functions.allowance(self.c.address, m.address).call() < self.cap:
                self.c.send(token.functions.approve(m.address, self.cap))
            self.c.send(m.functions.submitQuote(sid, self.tranche, self.cap, rate))

    def step(self) -> list[str]:
        actions, m, now = [], self.c.market, self.c.now()
        for sid in range(1, m.functions.seriesCount().call() + 1):
            if sid in self.quoted:
                continue
            s = self.c.series(sid)
            if s["state"] != 1 or now >= s["auctionEnd"] or s["sizes"][self.tranche] == 0:
                continue
            seconds = s["coverageDuration"]
            rate = tranche_rates_bps(list(s["sizes"]), seconds, self.model)[self.tranche] + self.edge
            amount = min(self.cap, s["sizes"][self.tranche])
            try:
                check(self.limits, asset=s["asset"], amount=amount, current_exposure=self.exposure,
                      rate_bps=rate, seconds_to_deadline=s["auctionEnd"] - now)
                self._send_quote(s, sid, min(rate, 10_000))
                self.quoted.add(sid)
                self.exposure += amount
                actions.append(f"quote#{sid}/t{self.tranche}@{rate}bps")
            except PolicyViolation as e:
                log.info("series %s skipped by policy: %s", sid, e)
                self.quoted.add(sid)
        return actions

    def collect(self) -> list[str]:
        """Claim positions and redeem tranche tokens for resolved series."""
        out, m = [], self.c.market
        for sid in range(1, m.functions.seriesCount().call() + 1):
            s = self.c.series(sid)
            if s["state"] not in (2, 3, 4):
                continue
            for idx in range(m.functions.quotesLength(sid, self.tranche).call()):
                q = m.functions.getQuote(sid, self.tranche, idx).call()
                if q[0].lower() == self.holder.lower() and not q[4]:
                    if self.acct:
                        a = self.c.contract("MandateAccount", self.acct)
                        self.c.send(a.functions.execute(m.address, Chain.encode(m, "claimPosition", [sid, self.tranche, idx])))
                    else:
                        self.c.send(m.functions.claimPosition(sid, self.tranche, idx))
                    out.append(f"claim#{sid}/{idx}")
            if s["state"] == 3:
                tid = m.functions.tokenId(sid, self.tranche + 1).call()
                bal = m.functions.balanceOf(self.holder, tid).call()
                if bal > 0 and not self.acct:
                    self.c.send(m.functions.redeemTranche(sid, self.tranche, bal))
                    out.append(f"redeem#{sid}")
        return out
