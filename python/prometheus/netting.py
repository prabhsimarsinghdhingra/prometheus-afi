"""Engine 09 helper: multilateral netting of compatible obligations. Conserves every participant's net position
exactly (integers) and returns a minimal-ish set of settlement transfers (greedy debtor->creditor matching)."""
from __future__ import annotations
from collections import defaultdict
from dataclasses import dataclass


@dataclass(frozen=True)
class Obligation:
    payer: str
    payee: str
    token: str
    amount: int


def net(obligations: list[Obligation]) -> dict:
    pos: dict[tuple[str, str], int] = defaultdict(int)   # (token, party) -> net receivable
    gross = defaultdict(int)
    for o in obligations:
        if o.amount < 0 or o.payer == o.payee:
            raise ValueError("invalid obligation")
        pos[(o.token, o.payer)] -= o.amount
        pos[(o.token, o.payee)] += o.amount
        gross[o.token] += o.amount
    transfers, by_token = [], defaultdict(list)
    for (tok, party), v in pos.items():
        by_token[tok].append([party, v])
    for tok, rows in by_token.items():
        assert sum(v for _, v in rows) == 0
        debtors = sorted([r for r in rows if r[1] < 0], key=lambda r: r[1])
        creditors = sorted([r for r in rows if r[1] > 0], key=lambda r: -r[1])
        i = j = 0
        while i < len(debtors) and j < len(creditors):
            pay = min(-debtors[i][1], creditors[j][1])
            transfers.append(Obligation(debtors[i][0], creditors[j][0], tok, pay))
            debtors[i][1] += pay; creditors[j][1] -= pay
            if debtors[i][1] == 0: i += 1
            if creditors[j][1] == 0: j += 1
    netted = defaultdict(int)
    for t in transfers: netted[t.token] += t.amount
    return {"transfers": transfers, "gross": dict(gross), "net": dict(netted),
            "reduction": {k: 1 - netted.get(k, 0) / v for k, v in gross.items() if v}}
