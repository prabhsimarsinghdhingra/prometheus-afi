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
from prometheus import prism
from prometheus.pricing import PricingModel, tranche_rates_bps
from prometheus.policy import Limits
from prometheus.agents.keeper import Keeper
from prometheus.agents.originator import Originator
from prometheus.agents.underwriter import Underwriter
from prometheus.agents.solver import Solver
from prometheus.agents.relayer import MockRelayer
from eth_abi import encode
from prometheus.liquidity import CreditMarketAdapter, best_package
from prometheus.portfolio import Exposure, summarize
from prometheus.netting import Obligation, net as netting
from prometheus.discovery import RiskDiscovery
from eth_account.messages import encode_typed_data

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
    "junior-agent":  Underwriter(role("local", 2), 0, PricingModel(0.05), Limits(U(50000), U(500000), allowed_assets={tok.lower()}), U(10000)),
    "mezz-agent":    Underwriter(role("local", 3), 1, PricingModel(0.05), Limits(U(50000), U(500000), allowed_assets={tok.lower()}), U(20000)),
    "senior-agent-A": Underwriter(role("local", 4), 2, PricingModel(0.05), Limits(U(100000), U(500000), allowed_assets={tok.lower()}), U(70000)),
    "senior-agent-B": Underwriter(role("local", 5), 2, PricingModel(0.05), Limits(U(100000), U(500000), allowed_assets={tok.lower()}), U(70000), edge_bps=25),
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


# ───────────────────────── Part C: protected credit ─────────────────────────
hr("PART C - credit with verified protection: default waterfall (chain 31337)")
D = orig.dep; cr = D["credit"]
borrower, lender, liq = role("local", 12), role("local", 13), role("local", 14)
credit = lambda c: c.contract("CreditMarket", cr["market"])
ledger = lambda c: c.contract("CollateralLedger", D["ledger"])
price_feed = orig.contract("MockRatioFeed", cr["priceFeed"]); coll_tok = cr["collateral"]
for f in feeds: orig.send(f.functions.set(10**18))
orig.send(price_feed.functions.set(2000 * 10**18))
spec2 = example_lst_depeg(U(100000), orig.now(), 90); spec2["event"]["threshold"] = 0.94
sid2 = Originator(orig).originate(spec2, tok, oracle)
for a in uw.values(): a.step()
orig.warp(3601); Keeper(keeperc).step()
orig.send(orig.erc20(tok).functions.mint(borrower.address, U(10000)))
borrower.send(borrower.erc20(tok).functions.approve(borrower.market.address, U(10000)))
borrower.send(borrower.market.functions.buyProtection(sid2, U(50000), U(10000)))
orig.send(orig.erc20(tok).functions.mint(lender.address, U(500000)))
lender.send(lender.erc20(tok).functions.approve(cr["market"], U(500000)))
lender.send(credit(lender).functions.supply(U(500000)))
print("liquidity discovery:", best_package([CreditMarketAdapter(orig, cr["market"]).offer()], tok, U(130000), 30, coll_tok)["fills"])
orig.send(orig.erc20(coll_tok).functions.mint(borrower.address, U(100)))
borrower.send(borrower.erc20(coll_tok).functions.approve(D["ledger"], U(100)))
borrower.send(ledger(borrower).functions.deposit(coll_tok, U(100)))
borrower.send(ledger(borrower).functions.setOperator(cr["market"], True))
borrower.send(borrower.market.functions.setApprovalForAll(cr["market"], True))
cap_plain = credit(borrower).functions.maxDebt(U(100), 0, 0, borrower.now() + 30 * 86400).call() / 1e6
cap_prot = credit(borrower).functions.maxDebt(U(100), sid2, U(50000), borrower.now() + 30 * 86400).call() / 1e6
print(f"borrowing capacity on $200k collateral: ${cap_plain:,.0f} plain  ->  ${cap_prot:,.0f} with verified protection (haircut + hard cap applied)")
borrower.send(credit(borrower).functions.borrow(U(100), U(130000), 30 * 86400, sid2, U(50000)))
print("borrowed $130,000 against 100 collateral units + 50k protection")
assets0 = credit(lender).functions.totalAssets().call() / 1e6
orig.send(price_feed.functions.set(1000 * 10**18))
orig.send(orig.erc20(tok).functions.mint(liq.address, U(200000)))
liq.send(liq.erc20(tok).functions.approve(cr["market"], U(200000)))
liq.send(credit(liq).functions.liquidate(1))
print(f"collateral crashed 50% -> liquidated; shortfall = ${credit(liq).functions.loans(1).call()[9] / 1e6:,.2f}")
for f in feeds: orig.send(f.functions.set(70 * 10**16))
Keeper(keeperc).step(); orig.warp(3700); Keeper(keeperc).step()
orig.send(credit(liq).functions.coverShortfall(1))
print(f"depeg paid out; shortfall now ${credit(liq).functions.loans(1).call()[9] / 1e6:,.2f}; lender pool ${assets0:,.0f} -> ${credit(liq).functions.totalAssets().call() / 1e6:,.2f} (lenders made whole)")

# ───────────────────────── Part D: systemic risk + netting ─────────────────────────
hr("PART D - correlated tail risk and netting (pure engines)")
ex = lambda rho: [Exposure(n, 1e6, 0.03, 1.0, rho) for n in ["stable-A", "LST-B", "bridge-C", "lending-D", "restake-E", "oracle-F"]]
a, b = summarize(ex(0.0)), summarize(ex(0.6))
print(f"6 protection books, same expected loss ${a['joint']['EL']:,.0f}: tail ES99 independent ${a['joint']['ES99']:,.0f} vs correlated ${b['joint']['ES99']:,.0f}  (x{b['tail_multiplier']:.2f}); capital charge ${b['capital_charge']:,.0f}")
r = netting([Obligation("A", "B", "usdc", 100), Obligation("B", "C", "usdc", 100), Obligation("C", "A", "usdc", 90)])
print(f"netting: gross {r['gross']['usdc']} -> net {r['net']['usdc']} ({r['reduction']['usdc']:.0%} less settlement)")

# on-chain netting: three parties, $290 gross ring, only $10 of liquidity needed
n_adm = role("local", 1); NS = lambda c: c.contract("NettingSettlement", D["netting"])
pa, pb, pc = role("local", 2), role("local", 3), role("local", 4)
domain = {"name": "PrometheusNetting", "version": "1", "chainId": pa.chain_id, "verifyingContract": D["netting"]}
types = {"Obligation": [{"name": "payer", "type": "address"}, {"name": "payee", "type": "address"}, {"name": "token", "type": "address"},
                         {"name": "amount", "type": "uint256"}, {"name": "nonce", "type": "uint256"}, {"name": "deadline", "type": "uint64"}]}
def signed(payer, payee, amt, nonce):
    o = {"payer": payer.address, "payee": payee.address, "token": tok, "amount": U(amt), "nonce": nonce, "deadline": orig.now() + 3600}
    sig = payer.account.sign_message(encode_typed_data(domain_data=domain, message_types=types, message_data=o)).signature
    return (o["payer"], o["payee"], o["token"], o["amount"], o["nonce"], o["deadline"]), sig
for p_ in (pa, pb, pc): orig.send(p_.erc20(tok).functions.mint(p_.address, U(1000)))
pa.send(pa.erc20(tok).functions.approve(D["netting"], U(10))); pa.send(NS(pa).functions.deposit(tok, U(10)))
batch = [signed(pa, pb, 100, 7), signed(pb, pc, 100, 7), signed(pc, pa, 90, 7)]
pa.send(NS(pa).functions.settle([b[0] for b in batch], [b[1] for b in batch]))
print(f"ON-CHAIN netting: $290 gross settled with $10 of deposited liquidity; party C balance = ${NS(pc).functions.balance(tok, pc.address).call() / 1e6:,.2f}")

# ───────────────────────── Part E: automatic risk discovery ─────────────────────────
hr("PART E - automatic risk discovery from live ledger state")
for f in [price_feed]: orig.send(f.functions.set(2000 * 10**18))
orig.send(orig.erc20(coll_tok).functions.mint(borrower.address, U(100)))
borrower.send(borrower.erc20(coll_tok).functions.approve(D["ledger"], U(100)))
borrower.send(ledger(borrower).functions.deposit(coll_tok, U(100)))
borrower.send(ledger(borrower).functions.pledge(coll_tok, U(100), borrower.address, b"\x00" * 31 + b"\x09"))
disc = RiskDiscovery(orig, tok, {coll_tok: cr["priceOracle"]}, min_exposure_value=U(10000))
for pr in disc.propose():
    print(pr.rationale)
    print("   spec hash", prism.spec_hash(pr.spec).hex()[:16] + "..", "| valid:", pr.valid, "| issues:", pr.issues or "none")

print("\nDONE: risk market, cross-chain intents, protected credit, systemic risk and netting executed on real EVM nodes.")
