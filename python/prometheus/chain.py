"""Thin, chain-agnostic EVM client: works on any EVM network via RPC. No registration, no API keys beyond an RPC URL."""
from __future__ import annotations
import json, os, time
from pathlib import Path
from eth_account import Account
from web3 import Web3

ABI_DIR = Path(__file__).parent / "abi"


def load_abi(name: str):
    return json.loads((ABI_DIR / f"{name}.json").read_text())


class TxFailed(Exception):
    pass


class Chain:
    def __init__(self, name: str, rpc: str, deployment: str | dict, key: str | None = None):
        self.name = name
        self.w3 = Web3(Web3.HTTPProvider(rpc, request_kwargs={"timeout": 60}))
        if not self.w3.is_connected():
            raise ConnectionError(f"cannot reach RPC for {name}")
        self.chain_id = self.w3.eth.chain_id
        self.dep = deployment if isinstance(deployment, dict) else json.loads(Path(deployment).read_text())
        self.account = Account.from_key(key) if key else None
        self._contracts: dict[str, object] = {}

    # ── contracts ──
    def contract(self, abi_name: str, address: str):
        k = f"{abi_name}@{address}"
        if k not in self._contracts:
            self._contracts[k] = self.w3.eth.contract(address=Web3.to_checksum_address(address), abi=load_abi(abi_name))
        return self._contracts[k]

    @property
    def market(self): return self.contract("PrometheusMarket", self.dep["market"])
    @property
    def registry(self): return self.contract("PrismRegistry", self.dep["registry"])
    @property
    def settler(self): return self.contract("IntentSettler", self.dep["settler"])
    @property
    def messenger(self): return self.contract("MockMessenger", self.dep["messenger"])
    def erc20(self, addr): return self.contract("MockERC20", addr)  # standard ERC20 ABI surface is a subset

    @property
    def address(self) -> str:
        return self.account.address

    # ── transactions ──
    def _fees(self) -> dict:
        blk = self.w3.eth.get_block("latest")
        base = blk.get("baseFeePerGas")
        if base is None:
            return {"gasPrice": self.w3.eth.gas_price}
        try:
            tip = self.w3.eth.max_priority_fee
        except Exception:
            tip = Web3.to_wei(1, "gwei")
        return {"maxFeePerGas": 2 * base + tip, "maxPriorityFeePerGas": tip}

    def send(self, fn, value: int = 0, gas_mult: float = 1.3):
        """Sign + send a contract function call, wait for the receipt, raise on revert."""
        if not self.account:
            raise RuntimeError("no signing key configured")
        tx = fn.build_transaction({"from": self.address, "value": value, "chainId": self.chain_id,
                                   "nonce": self.w3.eth.get_transaction_count(self.address, "pending"), **self._fees()})
        tx["gas"] = int(self.w3.eth.estimate_gas(tx) * gas_mult)
        signed = self.account.sign_transaction(tx)
        h = self.w3.eth.send_raw_transaction(signed.raw_transaction)
        rc = self.w3.eth.wait_for_transaction_receipt(h, timeout=180)
        if rc.status != 1:
            raise TxFailed(f"{self.name}: tx {h.hex()} reverted")
        return rc

    @staticmethod
    def encode(contract, fn_name: str, args: list) -> bytes:
        return bytes.fromhex(contract.encode_abi(fn_name, args=args)[2:])

    def series(self, sid: int) -> dict:
        """getSeries as a dict keyed by the ABI field names (no fragile tuple indices)."""
        fn = next(x for x in load_abi("PrometheusMarket") if x.get("name") == "getSeries")
        names = [c["name"] for c in fn["outputs"][0]["components"]]
        return dict(zip(names, self.market.functions.getSeries(sid).call()))

    def now(self) -> int:
        return self.w3.eth.get_block("latest")["timestamp"]

    def warp(self, seconds: int):
        """Local dev nodes only (hardhat/anvil)."""
        self.w3.provider.make_request("evm_increaseTime", [seconds])
        self.w3.provider.make_request("evm_mine", [])


def load_chains(config_path: str, key: str | None = None, only: list[str] | None = None) -> dict[str, Chain]:
    cfg = json.loads(Path(config_path).read_text())
    base = Path(config_path).parent
    out = {}
    for name, c in cfg["chains"].items():
        if only and name not in only:
            continue
        rpc = os.path.expandvars(c["rpc"])
        out[name] = Chain(name, rpc, base / c["deployment"], key)
    return out
