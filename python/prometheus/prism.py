"""PRISM: Programmable Risk and Instrument Specification Model.
Canonical JSON -> keccak256 -> instrument identity (registered in PrismRegistry)."""
from __future__ import annotations
import json
from eth_utils import keccak

FAMILIES = {"PARAMETRIC_PROTECTION", "DERIVATIVE", "CREDIT", "FINANCING", "YIELD", "SETTLEMENT"}
OPERATORS = {"LESS_THAN"}  # market contract currently implements downside-breach protection
WAD = 10**18


def canonical_bytes(spec: dict) -> bytes:
    return json.dumps(spec, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def spec_hash(spec: dict) -> bytes:
    return keccak(canonical_bytes(spec))


def validate(spec: dict) -> list[str]:
    """Returns a list of problems (empty = valid for the on-chain PrometheusMarket)."""
    errs: list[str] = []
    need = ["spec_version", "instrument_type", "underlying", "event", "payout", "duration", "resolution", "capital", "market"]
    errs += [f"missing '{k}'" for k in need if k not in spec]
    if errs:
        return errs
    if spec["instrument_type"] not in FAMILIES:
        errs.append("unknown instrument_type")
    if spec["instrument_type"] == "PARAMETRIC_PROTECTION":
        ev, pay, dur = spec["event"], spec["payout"], spec["duration"]
        if ev.get("operator") not in OPERATORS:
            errs.append("only LESS_THAN events are supported by PrometheusMarket v1")
        if not (0 < float(ev.get("threshold", 0))):
            errs.append("event.threshold must be positive (1e18-scaled ratio semantics; may exceed 1 for price-type metrics)")
        if not (0 < float(pay.get("floor_ratio", 0)) < float(ev.get("threshold", 0))):
            errs.append("payout.floor_ratio must be in (0, threshold)")
        if int(pay.get("maximum_payout", 0)) <= 0:
            errs.append("payout.maximum_payout must be a positive integer in token base units")
        if int(dur.get("end", 0)) <= int(dur.get("start", 0)):
            errs.append("duration.end must be after start")
        if int(ev.get("observation_window", -1)) < 0:
            errs.append("event.observation_window required")
        if spec["capital"].get("collateralisation") != "FULL":
            errs.append("capital.collateralisation must be FULL (no fractional reserve)")
        if int(spec["resolution"].get("minimum_sources", 0)) < 2:
            errs.append("resolution.minimum_sources should be >= 2")
    return errs


def to_market_params(spec: dict, asset: str, oracle: str, tranche_weights=(10, 20, 70), auction_duration=3600) -> dict:
    """Map a validated PARAMETRIC_PROTECTION spec onto PrometheusMarket.createSeries params."""
    errs = validate(spec)
    if errs:
        raise ValueError("; ".join(errs))
    total = int(spec["payout"]["maximum_payout"])
    w = sum(tranche_weights)
    sizes = [total * x // w for x in tranche_weights]
    sizes[2] += total - sum(sizes)  # exact remainder to senior so sum == total
    return {
        "asset": asset, "oracle": oracle, "specHash": spec_hash(spec), "sizes": sizes,
        "threshold": int(round(float(spec["event"]["threshold"]) * WAD)),
        "floor": int(round(float(spec["payout"]["floor_ratio"]) * WAD)),
        "observation": int(spec["event"]["observation_window"]),
        "auctionDuration": auction_duration,
        "coverageDuration": int(spec["duration"]["end"]) - int(spec["duration"]["start"]),
    }


def example_lst_depeg(max_payout: int, start: int, days: int = 90) -> dict:
    return {
        "spec_version": "1.0", "instrument_type": "PARAMETRIC_PROTECTION",
        "underlying": {"asset": "LST_ETH", "reference": "ETH"},
        "event": {"metric": "MEDIAN_RATIO", "operator": "LESS_THAN", "threshold": 0.95, "observation_window": 3600},
        "payout": {"type": "LINEAR_SEVERITY", "maximum_payout": str(max_payout), "currency": "USDC", "floor_ratio": 0.80},
        "duration": {"start": start, "end": start + days * 86400},
        "resolution": {"oracle_policy": "MULTI_SOURCE", "minimum_sources": 2, "finality_policy": "DEFINED"},
        "capital": {"collateralisation": "FULL", "collateral_asset": "USDC"},
        "market": {"auction_type": "UNIFORM_PRICE", "tranches": ["JUNIOR", "MEZZANINE", "SENIOR"]},
    }
