"""Minimal event indexer -> SQLite (read model for dashboards / risk analytics). No server, no accounts."""
from __future__ import annotations
import json, sqlite3
from .chain import Chain


class Indexer:
    def __init__(self, chain: Chain, db_path: str = "prometheus.db"):
        self.c = chain
        self.db = sqlite3.connect(db_path)
        self.db.execute("create table if not exists events(chain text, block int, tx text, log_index int, contract text, name text, args text, primary key(chain, tx, log_index))")
        self.db.execute("create table if not exists cursor(chain text primary key, block int)")
        row = self.db.execute("select block from cursor where chain=?", (chain.name,)).fetchone()
        self.next_block = row[0] if row else chain.dep.get("marketDeployBlock", 0)

    def step(self, max_range: int = 2000) -> int:
        head = self.c.w3.eth.block_number
        if head < self.next_block:
            return 0
        to = min(head, self.next_block + max_range)
        n = 0
        for label, contract in (("market", self.c.market), ("registry", self.c.registry), ("settler", self.c.settler)):
            for ev_abi in [e for e in contract.abi if e["type"] == "event"]:
                for ev in getattr(contract.events, ev_abi["name"])().get_logs(from_block=self.next_block, to_block=to):
                    self.db.execute("insert or ignore into events values(?,?,?,?,?,?,?)",
                                    (self.c.name, ev["blockNumber"], ev["transactionHash"].hex(), ev["logIndex"], label, ev["event"],
                                     json.dumps(dict(ev["args"]), default=lambda o: o.hex() if hasattr(o, "hex") else str(o))))
                    n += 1
        self.next_block = to + 1
        self.db.execute("insert or replace into cursor values(?,?)", (self.c.name, self.next_block))
        self.db.commit()
        return n
