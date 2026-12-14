"""Keeper: the permissionless liveness agent. Anyone can run one. It
  * finalizes ended auctions (computes the verified sorted order for the contract),
  * cancels stale auctions,
  * pokes active series when the oracle shows a breach (so sustained breaches get paid),
  * expires finished series.
It cannot steal or redirect funds: every action is a public permissionless function validated on-chain."""
from __future__ import annotations
import logging
from ..chain import Chain

log = logging.getLogger("keeper")
AUCTION, ACTIVE, SETTLED, CANCELLED = 1, 2, 3, 4


class Keeper:
    def __init__(self, chain: Chain):
        self.c = chain

    def sorted_order(self, sid: int, t: int) -> list[int]:
        m = self.c.market
        n = m.functions.quotesLength(sid, t).call()
        qs = [(m.functions.getQuote(sid, t, i).call()[3], i) for i in range(n)]  # (rateBps, idx)
        return [i for _, i in sorted(qs)]

    def step(self) -> list[str]:
        m, actions = self.c.market, []
        now = self.c.now()
        for sid in range(1, m.functions.seriesCount().call() + 1):
            s = self.c.series(sid)
            state, auction_end, end, breach_since = s["state"], s["auctionEnd"], s["end"], s["breachSince"]
            try:
                if state == AUCTION and now >= auction_end:
                    orders = [self.sorted_order(sid, t) for t in range(3)]
                    self.c.send(m.functions.finalize(sid, *orders))
                    actions.append(f"finalize#{sid}")
                elif state == ACTIVE and now >= end:
                    self.c.send(m.functions.expire(sid))
                    actions.append(f"expire#{sid}")
                elif state == ACTIVE:
                    valid, ratio = self.c.contract("MultiSourceOracle", s["oracle"]).functions.read().call()
                    if valid and (ratio < s["threshold"] or breach_since != 0):
                        self.c.send(m.functions.poke(sid))
                        actions.append(f"poke#{sid}")
            except Exception as e:  # keep the loop alive; another keeper may have acted first
                log.warning("series %s: %s", sid, e)
        return actions
