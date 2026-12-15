"""Operator toolkit for a deployed PROMETHEUS stack (testnets / local). One key (AGENT_PRIVATE_KEY or DEPLOYER_PRIVATE_KEY) plays every role.
  python demo_testnet.py --config ../config.json --chain sepolia <command> [options]
Commands: status | faucet | originate | auction | buy | depeg | restore | claim | warp (local nodes only)
Testnet-only: uses the open-mint test token and controllable test feeds that deploy.js creates. Never point this at real assets."""
import argparse, os, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from prometheus.chain import load_chains
from prometheus.prism import example_lst_depeg
from prometheus.pricing import PricingModel, tranche_rates_bps
from prometheus.policy import Limits
from prometheus.agents.originator import Originator
from prometheus.agents.underwriter import Underwriter

STATES = ["None", "Auction", "Active", "Settled", "Cancelled"]
U = lambda n: int(float(n) * 10**6)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default="../config.json"); ap.add_argument("--chain", required=True)
    ap.add_argument("cmd", choices=["status", "faucet", "originate", "auction", "buy", "depeg", "restore", "claim", "warp"])
    ap.add_argument("--amount", type=float, default=100000, help="USD: faucet amount / protection payout / coverage to buy")
    ap.add_argument("--days", type=int, default=30); ap.add_argument("--auction-seconds", type=int, default=600)
    ap.add_argument("--series", type=int); ap.add_argument("--ratio", type=float, default=0.88); ap.add_argument("--seconds", type=int, default=3700)
    a = ap.parse_args()
    key = os.getenv("AGENT_PRIVATE_KEY") or os.getenv("DEPLOYER_PRIVATE_KEY")
    c = load_chains(a.config, key, only=[a.chain])[a.chain]
    tok, oracle = c.dep["testToken"], c.dep["testOracle"]
    feeds = [c.contract("MockRatioFeed", f) for f in c.dep["testFeeds"]]
    sid = a.series or c.market.functions.seriesCount().call()
    set_feeds = lambda r: [c.send(f.functions.set(int(r * 10**18))) for f in feeds]

    if a.cmd == "faucet":
        c.send(c.erc20(tok).functions.mint(c.address, U(a.amount))); print(f"minted {a.amount:,.0f} pUSD to {c.address}")
    elif a.cmd == "originate":
        set_feeds(1.0)
        spec = example_lst_depeg(U(a.amount), c.now(), a.days)
        sid = Originator(c).originate(spec, tok, oracle, auction_duration=a.auction_seconds)
        print(f"series #{sid} created; auction open for {a.auction_seconds}s. Next: auction, then wait, then keeper --once")
    elif a.cmd == "auction":
        s = c.series(sid); sizes = list(s["sizes"])
        c.send(c.erc20(tok).functions.mint(c.address, sum(sizes)))
        for t in range(3):
            lim = Limits(sizes[t], 10**15, allowed_assets={tok.lower()})
            print(Underwriter(c, t, PricingModel(0.05), lim, sizes[t]).step())
        print("model rates (bps):", tranche_rates_bps(sizes, s["coverageDuration"], PricingModel(0.05)))
    elif a.cmd == "buy":
        prem = c.market.functions.quotePremium(sid, U(a.amount)).call()
        c.send(c.erc20(tok).functions.mint(c.address, prem)); c.send(c.erc20(tok).functions.approve(c.market.address, prem))
        c.send(c.market.functions.buyProtection(sid, U(a.amount), prem)); print(f"bought ${a.amount:,.0f} cover for {prem/1e6:,.2f} pUSD")
    elif a.cmd == "depeg":
        set_feeds(a.ratio); print(f"all test feeds set to {a.ratio}. Now run keeper --once, wait the observation window, run it again")
    elif a.cmd == "restore":
        set_feeds(1.0); print("feeds restored to 1.0")
    elif a.cmd == "claim":
        before = c.erc20(tok).functions.balanceOf(c.address).call()
        bal = c.market.functions.balanceOf(c.address, c.market.functions.tokenId(sid, 0).call()).call()
        if bal: c.send(c.market.functions.claimPayout(sid, bal)); print(f"claimed protection payout on {bal/1e6:,.0f} coverage")
        for t in range(3):
            lim = Limits(10**15, 10**15, allowed_assets={tok.lower()})
            print(f"tranche {t}:", Underwriter(c, t, PricingModel(0.05), lim, 0).collect())
        print(f"pUSD balance change: {(c.erc20(tok).functions.balanceOf(c.address).call() - before)/1e6:+,.2f}")
    elif a.cmd == "warp":
        c.warp(a.seconds); print(f"warped {a.seconds}s (local nodes only)")
    if not sid:
        return
    s = c.series(sid)
    print(f"series #{sid}: state={STATES[s['state']]} rates={list(s['rates'])} sold={s['coverageSold']/1e6:,.0f} payout={s['payoutTotal']/1e6:,.2f} "
          f"severity={s['severity']/1e18:.4f} breachSince={s['breachSince']}")


if __name__ == "__main__":
    main()
