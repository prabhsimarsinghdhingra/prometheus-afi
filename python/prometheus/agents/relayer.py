"""LOCAL-DEMO relayer for MockMessenger (stands in for CCIP's DON). NOT used in production:
on live networks the CCIPMessenger adapter delivers messages through Chainlink CCIP."""
from __future__ import annotations
from ..chain import Chain


class MockRelayer:
    def __init__(self, chains: dict[str, Chain]):
        self.chains = chains
        self.by_id = {c.chain_id: c for c in chains.values()}
        self.cursor = {n: 0 for n in chains}
        self.delivered: set[tuple[int, int]] = set()

    def step(self) -> list[str]:
        out = []
        for name, src in self.chains.items():
            head = src.w3.eth.block_number
            for ev in src.messenger.events.MessageSent().get_logs(from_block=self.cursor[name], to_block=head):
                a = ev["args"]
                key = (src.chain_id, a["id"])
                dst = self.by_id.get(int(a["dstChainId"]))
                if key in self.delivered or dst is None:
                    continue
                dst.send(dst.messenger.functions.deliver(src.chain_id, a["srcSettler"], a["dstSettler"], a["payload"]))
                self.delivered.add(key)
                out.append(f"relayed {name}#{a['id']} -> {dst.name}")
            self.cursor[name] = head + 1
        return out
