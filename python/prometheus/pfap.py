"""PFAP v0: PROMETHEUS Financial Agent Protocol. Signed, typed, replay-protected messages between independent agents.
Every message is an EIP-712 envelope over a canonical-JSON payload; any party can verify who sent it without a registry,
an account or a server. Transport is out of scope (HTTP, libp2p, a mempool-style gossip, or just a file): the signature is the trust.
Message types: RISK_PROPOSAL, QUOTE, FILL_ATTEST, AGENT_CARD (capability declaration, in the spirit of ERC-8004 identity)."""
from __future__ import annotations
import json
from dataclasses import dataclass, field
from eth_account import Account
from eth_account.messages import encode_typed_data
from eth_utils import keccak, to_checksum_address

MSG_TYPES = {"RISK_PROPOSAL", "QUOTE", "FILL_ATTEST", "AGENT_CARD"}
REQUIRED = {  # minimal payload schema per message type (deterministic validation, no AI involved)
    "RISK_PROPOSAL": {"specHash", "uri"},
    "QUOTE": {"chainId", "market", "seriesId", "tranche", "capacity", "rateBps"},
    "FILL_ATTEST": {"orderId", "dstChainId", "txHash"},
    "AGENT_CARD": {"name", "capabilities", "chains"},
}
DOMAIN = {"name": "PFAP", "version": "0"}
TYPES = {"Envelope": [
    {"name": "msgType", "type": "string"}, {"name": "sender", "type": "address"}, {"name": "nonce", "type": "uint256"},
    {"name": "expiry", "type": "uint64"}, {"name": "payloadHash", "type": "bytes32"}]}


class PfapError(Exception):
    pass


def payload_hash(payload: dict) -> bytes:
    return keccak(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode())


def _typed(env: dict):
    msg = dict(env)
    msg["payloadHash"] = bytes.fromhex(env["payloadHash"][2:]) if isinstance(env["payloadHash"], str) else env["payloadHash"]
    return encode_typed_data(domain_data=DOMAIN, message_types=TYPES, message_data=msg)


def sign(msg_type: str, payload: dict, private_key: str, nonce: int, expiry: int) -> dict:
    if msg_type not in MSG_TYPES:
        raise PfapError("unknown message type")
    missing = REQUIRED[msg_type] - set(payload)
    if missing:
        raise PfapError(f"payload missing {sorted(missing)}")
    acct = Account.from_key(private_key)
    env = {"msgType": msg_type, "sender": acct.address, "nonce": nonce, "expiry": expiry, "payloadHash": "0x" + payload_hash(payload).hex()}
    sig = acct.sign_message(_typed(env)).signature.hex()
    return {"envelope": env, "payload": payload, "signature": sig if sig.startswith("0x") else "0x" + sig}


@dataclass
class Verifier:
    """Stateful verifier: remembers seen (sender, nonce) pairs so a captured message cannot be replayed."""
    seen: set = field(default_factory=set)
    max_future_expiry: int = 24 * 3600

    def verify(self, m: dict, now: int) -> str:
        env, payload = m["envelope"], m["payload"]
        if env["msgType"] not in MSG_TYPES:
            raise PfapError("unknown message type")
        if REQUIRED[env["msgType"]] - set(payload):
            raise PfapError("payload schema violation")
        if env["expiry"] < now:
            raise PfapError("expired")
        if env["expiry"] > now + self.max_future_expiry:
            raise PfapError("expiry too far in the future")
        if "0x" + payload_hash(payload).hex() != env["payloadHash"]:
            raise PfapError("payload does not match signed hash")
        signer = Account.recover_message(_typed(env), signature=m["signature"])
        if to_checksum_address(signer) != to_checksum_address(env["sender"]):
            raise PfapError("signature does not match claimed sender")
        key = (signer, env["nonce"])
        if key in self.seen:
            raise PfapError("replay: nonce already used")
        self.seen.add(key)
        return signer
