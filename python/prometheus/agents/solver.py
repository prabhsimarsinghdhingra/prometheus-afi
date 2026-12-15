"""Solver agent: watches origin chains for ERC-7683 Open events and fills profitable intents on the destination
chain with its own inventory, then gets paid from the origin escrow once the cross-chain message lands.
Fully permissionless: any address can run one. No registration with users or with the protocol."""
from __future__ import annotations
import logging
from eth_abi import decode
from web3 import Web3
from ..chain import Chain
from ..policy import Limits, PolicyViolation, check

log = logging.getLogger("solver")
FILLDATA_T = "(address,uint256,uint256,address,(address,uint256,address,uint256,address,uint256),uint32)"


class Solver:
    def __init__(self, chains: dict[str, Chain], limits: Limits, min_profit_bps: int = 5, price_fn=None, start_block: dict | None = None):
        self.chains = chains
        self.by_id = {c.chain_id: c for c in chains.values()}
        self.limits, self.min_profit_bps = limits, min_profit_bps
        self.price = price_fn or (lambda token_in, token_out: 1.0)  # stablecoin-parity default; plug a real quote source
        self.cursor = {n: (start_block or {}).get(n, 0) for n in chains}
        self.done: set[bytes] = set()
        self.exposure = 0

    def scan(self) -> list[dict]:
        orders = []
        for name, c in self.chains.items():
            head = c.w3.eth.block_number
            if head < self.cursor[name]:
                continue
            for ev in c.settler.events.Open().get_logs(from_block=self.cursor[name], to_block=head):
                orders.append({"origin": c, "orderId": ev["args"]["orderId"], "resolved": ev["args"]["resolvedOrder"]})
            self.cursor[name] = head + 1
        return orders

    def try_fill(self, o: dict) -> str | None:
        oid, origin = o["orderId"], o["origin"]
        if oid in self.done:
            return None
        fi = o["resolved"]["fillInstructions"][0]
        dst = self.by_id.get(int(fi["destinationChainId"]))
        if dst is None:
            return None  # not a chain we serve
        od = bytes(fi["originData"])
        user, nonce, ochain, osettler, intent, deadline = decode([FILLDATA_T], od)[0]
        in_tok, in_amt, out_tok, out_amt, recipient, _ = intent
        if origin.settler.functions.orders(oid).call()[0] != 1 or dst.settler.functions.filledBy(oid).call() != "0x" + "00" * 20:
            self.done.add(oid)
            return None
        fee_bps = origin.settler.functions.protocolFeeBps().call()
        receive = in_amt - in_amt * fee_bps // 10_000
        cost = out_amt * self.price(in_tok, out_tok)
        profit_bps = (receive - cost) / max(cost, 1) * 1e4
        try:
            check(self.limits, asset=out_tok, amount=out_amt, current_exposure=self.exposure,
                  seconds_to_deadline=deadline - dst.now(), counterparties=(user, recipient))
            if profit_bps < self.min_profit_bps:
                raise PolicyViolation(f"profit {profit_bps:.1f}bps below floor")
            tok = dst.erc20(out_tok)
            if tok.functions.balanceOf(dst.address).call() < out_amt:
                raise PolicyViolation("insufficient solver inventory")
        except PolicyViolation as e:
            log.info("skip %s: %s", oid.hex()[:10], e)
            return None
        if tok.functions.allowance(dst.address, dst.settler.address).call() < out_amt:
            dst.send(tok.functions.approve(dst.settler.address, out_amt))
        fee = dst.settler.functions.quoteFill(origin.chain_id).call()
        filler = bytes(12) + bytes.fromhex(origin.address[2:])  # abi.encode(address)
        dst.send(dst.settler.functions.fill(oid, od, filler), value=int(fee * 1.2) + 1)
        self.done.add(oid)
        return f"filled {oid.hex()[:10]} {origin.name}->{dst.name} out={out_amt} profit={profit_bps:.1f}bps"

    def step(self) -> list[str]:
        out = []
        for o in self.scan():
            try:
                r = self.try_fill(o)
                if r:
                    out.append(r)
            except Exception as e:
                log.warning("fill failed: %s", e)
        return out
