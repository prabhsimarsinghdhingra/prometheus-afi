"""End-to-end local demo on TWO real EVM nodes (chain 31337 and 31338): no mocks of the protocol logic.
  Part A: risk origination -> competitive tranche auction -> protection -> depeg -> waterfall payout (single chain)
  Part B: cross-chain transfer by intent: user locks on chain A, solver pays on chain B, escrow released after message
Run via scripts/local_demo.sh (starts nodes, deploys, wires, runs this)."""
import json, sys
from pathlib import Path
from eth_account import Account
Account.enable_unaudited_hdwallet_features()
sys.path.insert(0, str(Path(__file__).parent))
from prometheus.chain import Chain
from prometheus.prism import example_lst_depeg
from prometheus.pricing import PricingModel, tranche_rates_bps
from prometheus.policy import Limits
from prometheus.agents.keeper import Keeper
from prometheus.agents.originator import Originator
from prometheus.agents.underwriter import Underwriter
from prometheus.agents.solver import Solver
from prometheus.agents.relayer import MockRelayer
from eth_abi import encode

ROOT = Path(__file__).parent.parent
M = "test test test test test test test test test test test junk"
key = lambda i: Account.from_mnemonic(M, account_path=f"m/44'/60'/0'/0/{i}").key.hex()
U = lambda n: int(n * 10**6)
hr = lambda t: print(f"\n{'=' * 8} {t} {'=' * 8}")

dep = lambda n: ROOT / "deployments" / f"{n}.json"
RPC = {"local": "http://127.0.0.1:8545", "local2": "http://127.0.0.1:8546"}
role = lambda name, idx, chain="local": Chain(chain, RPC[chain], dep(chain), key(idx))
bal = lambda c, tok, who: c.erc20(tok).functions.balanceOf(who).call() / 1e6

# ───────────────────────── Part A: risk market ─────────────────────────
hr("PART A - parametric protection market (chain 31337)")
orig, keeperc, buyer = role("local", 1), role("local", 7), role("local", 6)
tok, oracle = orig.dep["testToken"], orig.dep["testOracle"]
feeds = [orig.contract("MockRatioFeed", f) for f in orig.dep["testFeeds"]]
for f in feeds: orig.send(f.functions.set(10**18))

uw = {  # independent agents, different views of the risk and different tranches
    "junior-agent":  Underwriter(role("local", 2), 0, PricingModel(0.05), Limits(U(50000), U(100000), allowed_assets={tok.lower()}), U(10000)),
    "mezz-agent":    Underwriter(role("local", 3), 1, PricingModel(0.05), Limits(U(50000), U(100000), allowed_assets={tok.lower()}), U(20000)),
    "senior-agent-A": Underwriter(role("local", 4), 2, PricingModel(0.05), Limits(U(100000), U(100000), allowed_assets={tok.lower()}), U(70000)),
    "senior-agent-B": Underwriter(role("local", 5), 2, PricingModel(0.05), Limits(U(100000), U(100000), allowed_assets={tok.lower()}), U(70000), edge_bps=25),
}
for n, a in uw.items(): orig.send(a.c.erc20(tok).functions.mint(a.c.address, U(200000)))
orig.send(orig.erc20(tok).functions.mint(buyer.address, U(100000)))
start0 = {n: bal(a.c, tok, a.c.address) for n, a in uw.items()}

spec = example_lst_depeg(U(100000), orig.now(), 90)
sid = Originator(orig).originate(spec, tok, oracle)
print(f"series #{sid} originated; PRISM spec hash registered on-chain")
print("model quotes (annual bps, jr/mezz/sr):", tranche_rates_bps([U(10000), U(20000), U(70000)], 90 * 86400, PricingModel(0.05)))
for n, a in uw.items(): print(f"  {n:15s} ->", a.step())

orig.warp(3601)
print("keeper:", Keeper(keeperc).step())
s = orig.series(sid)
print("state=Active  cleared rates (bps) jr/mezz/sr =", list(s["rates"]))

prem = orig.market.functions.quotePremium(sid, U(100000)).call()
buyer.send(buyer.erc20(tok).functions.approve(buyer.market.address, prem))
buyer.send(buyer.market.functions.buyProtection(sid, U(100000), prem))
print(f"buyer purchased $100,000 cover for premium ${prem/1e6:,.2f} USDC")

print("\n-- depeg: all 3 independent feeds drop to 0.88 --")
for f in feeds: orig.send(f.functions.set(88 * 10**16))
print("keeper:", Keeper(keeperc).step(), "(breach clock started)")
orig.warp(3700)
print("keeper:", Keeper(keeperc).step(), "(observation window elapsed -> trigger)")
s = orig.series(sid)
print(f"settled: severity={s['severity']/1e18:.4f}  payout=${s['payoutTotal']/1e6:,.2f}")
b0 = bal(buyer, tok, buyer.address)
buyer.send(buyer.market.functions.claimPayout(sid, U(100000)))
print(f"buyer received payout: ${bal(buyer, tok, buyer.address) - b0:,.2f}")
for n, a in uw.items():
    a.collect()
    print(f"  {n:15s} P&L ${bal(a.c, tok, a.c.address) - start0[n]:>+12,.2f}")
fees = orig.market.functions.accruedFees(tok).call() / 1e6
print(f"market contract balance: ${bal(orig, tok, orig.market.address):,.6f} = protocol fee accrued ${fees:,.6f} + rounding dust ${bal(orig, tok, orig.market.address) - fees:.6f}")

# ───────────────────────── Part B: cross-chain ─────────────────────────
hr("PART B - cross-chain asset transfer by intent (31337 -> 31338)")
A, B = role("local", 8), role("local", 9, "local2")
user_b = role("local2", 8, "local2")
tokA, tokB = A.dep["testToken"], B.dep["testToken"]
A.send(A.erc20(tokA).functions.mint(A.address, U(1000)))
B.send(B.erc20(tokB).functions.mint(B.address, U(5000)))
recipient = Account.from_key(key(10)).address
chains = {"local": role("local", 9), "local2": B}
solver = Solver(chains, Limits(U(10000), U(50000), allowed_assets={tokB.lower()}), min_profit_bps=5)
relayer = MockRelayer({"local": role("local", 11), "local2": role("local2", 11, "local2")})

A.send(A.erc20(tokA).functions.approve(A.settler.address, U(1000)))
t = A.settler.functions.TRANSFER_INTENT_TYPE().call()
data = encode(["(address,uint256,address,uint256,address,uint256)"], [(tokA, U(1000), tokB, U(995), recipient, B.chain_id)])
A.send(A.settler.functions.open((A.now() + 3600, t, data)))
print(f"user locked $1000 on chain {A.chain_id}; wants $995 delivered to recipient on chain {B.chain_id}")
print("solver:", solver.step())
print(f"recipient on chain {B.chain_id} now holds: ${bal(B, tokB, recipient):,.2f}   (before the message even lands)")
print("relayer:", relayer.step())
print(f"solver on origin chain was paid: ${bal(A, tokA, B.address):,.2f}  (escrow ${U(1000)/1e6:,.0f} minus 0.30% protocol fee)")
print("\nDONE: both flows executed on real EVM nodes.")
