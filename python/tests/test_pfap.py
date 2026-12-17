import sys, pathlib, copy
sys.path.insert(0, str(pathlib.Path(__file__).parent.parent))
import pytest
from eth_account import Account
from prometheus.pfap import sign, Verifier, PfapError

KEY = "0x" + "11" * 32
NOW = 1_800_000_000
QUOTE = {"chainId": 11155111, "market": "0xabc", "seriesId": 1, "tranche": 2, "capacity": 70_000_000_000, "rateBps": 531}


def test_sign_verify_roundtrip_recovers_the_sender():
    m = sign("QUOTE", QUOTE, KEY, nonce=1, expiry=NOW + 600)
    assert Verifier().verify(m, NOW) == Account.from_key(KEY).address


def test_tampering_and_forgery_are_rejected():
    m = sign("QUOTE", QUOTE, KEY, 1, NOW + 600)
    t = copy.deepcopy(m); t["payload"]["rateBps"] = 1
    with pytest.raises(PfapError, match="payload does not match"):
        Verifier().verify(t, NOW)
    f = copy.deepcopy(m); f["envelope"]["sender"] = Account.from_key("0x" + "22" * 32).address
    with pytest.raises(PfapError, match="does not match claimed sender"):
        Verifier().verify(f, NOW)
    e = copy.deepcopy(m); e["envelope"]["expiry"] += 5          # envelope edited after signing
    with pytest.raises(PfapError):
        Verifier().verify(e, NOW)


def test_expiry_replay_and_schema_rules():
    v = Verifier()
    m = sign("QUOTE", QUOTE, KEY, 7, NOW + 600)
    v.verify(m, NOW)
    with pytest.raises(PfapError, match="replay"):
        v.verify(m, NOW)
    with pytest.raises(PfapError, match="expired"):
        Verifier().verify(sign("QUOTE", QUOTE, KEY, 8, NOW - 1), NOW)
    with pytest.raises(PfapError, match="too far"):
        Verifier().verify(sign("QUOTE", QUOTE, KEY, 9, NOW + 10 * 86400), NOW)
    with pytest.raises(PfapError, match="missing"):
        sign("QUOTE", {"chainId": 1}, KEY, 1, NOW + 5)
    with pytest.raises(PfapError, match="unknown"):
        sign("TRADE", {}, KEY, 1, NOW + 5)
    card = sign("AGENT_CARD", {"name": "uw-1", "capabilities": ["UNDERWRITE_SENIOR"], "chains": [11155111]}, KEY, 1, NOW + 60)
    assert Verifier().verify(card, NOW) == Account.from_key(KEY).address
