"""Live financial dependency graph. Edges carry provenance: OBSERVED (onchain fact) vs INFERRED (model guess).
Downstream-exposure queries ignore inferred edges unless explicitly asked, so a wrong AI inference can't trigger actions."""
from __future__ import annotations
from collections import defaultdict, deque
from dataclasses import dataclass


@dataclass(frozen=True)
class Edge:
    src: str
    dst: str
    kind: str           # e.g. BACKS, COLLATERAL_OF, SECURED_BY, BRIDGES, PRICED_BY
    provenance: str     # OBSERVED | INFERRED
    confidence: float = 1.0
    notional: float = 0.0


class RiskGraph:
    def __init__(self):
        self._out: dict[str, list[Edge]] = defaultdict(list)

    def add(self, e: Edge):
        if e.provenance not in ("OBSERVED", "INFERRED"):
            raise ValueError("provenance must be OBSERVED or INFERRED")
        self._out[e.src].append(e)

    def downstream(self, failed: str, include_inferred: bool = False, min_confidence: float = 0.0):
        """Everything that depends (transitively) on `failed`, with the path and total notional at risk."""
        seen = {failed: (0.0, [failed])}
        q = deque([failed])
        while q:
            n = q.popleft()
            for e in self._out.get(n, []):
                if e.provenance == "INFERRED" and not include_inferred:
                    continue
                if e.confidence < min_confidence or e.dst in seen:
                    continue
                seen[e.dst] = (seen[n][0] + e.notional, seen[n][1] + [e.dst])
                q.append(e.dst)
        seen.pop(failed)
        return seen

    def concentration(self, key_nodes: list[str], include_inferred=False) -> dict[str, float]:
        """Total notional exposed to each key node (e.g. an oracle, a stablecoin, a bridge)."""
        return {k: sum(v[0] for v in self.downstream(k, include_inferred).values()) for k in key_nodes}
