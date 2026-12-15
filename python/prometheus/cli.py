"""Run any agent as a long-lived backend worker:  python -m prometheus.cli keeper --config config.json --chain sepolia
Secrets come from the environment (AGENT_PRIVATE_KEY). There is no UI and no user registration anywhere."""
from __future__ import annotations
import argparse, json, logging, os, time
from .chain import load_chains
from .agents.keeper import Keeper
from .agents.relayer import MockRelayer
from .agents.solver import Solver
from .agents.underwriter import Underwriter
from .indexer import Indexer
from .policy import Limits
from .pricing import PricingModel


def main():
    ap = argparse.ArgumentParser("prometheus")
    ap.add_argument("agent", choices=["keeper", "underwriter", "solver", "relayer", "indexer"])
    ap.add_argument("--config", default="config.json")
    ap.add_argument("--chain", help="chain name from config (keeper/underwriter/indexer)")
    ap.add_argument("--interval", type=float, default=float(os.getenv("POLL_SECONDS", 12)))
    ap.add_argument("--once", action="store_true")
    a = ap.parse_args()
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(name)s %(message)s")
    chains = load_chains(a.config, os.getenv("AGENT_PRIVATE_KEY") or os.getenv("DEPLOYER_PRIVATE_KEY"), only=[a.chain] if a.chain else None)
    cfg = json.load(open(a.config)).get("agents", {})
    if a.agent == "keeper":
        w = Keeper(chains[a.chain])
    elif a.agent == "indexer":
        w = Indexer(chains[a.chain], os.getenv("DB_PATH", "prometheus.db"))
    elif a.agent == "relayer":
        w = MockRelayer(chains)
    elif a.agent == "solver":
        s = cfg.get("solver", {})
        lim = Limits(max_per_action=int(s.get("max_per_fill", 10**12)), max_total_exposure=int(s.get("max_total", 10**13)),
                     allowed_assets={x.lower() for x in s["allowed_tokens"]})
        w = Solver(chains, lim, min_profit_bps=int(s.get("min_profit_bps", 5)))
    else:
        u = cfg["underwriter"]
        lim = Limits(max_per_action=int(u["max_per_series"]), max_total_exposure=int(u["max_total"]), min_rate_bps=int(u.get("min_rate_bps", 0)),
                     allowed_assets={x.lower() for x in u["allowed_tokens"]})
        w = Underwriter(chains[a.chain], int(u["tranche"]), PricingModel(p_event_annual=float(u["p_event_annual"])), lim,
                        int(u["capacity_per_series"]), int(u.get("edge_bps", 0)), u.get("mandate_account"))
    while True:
        try:
            r = w.step()
            if r:
                logging.getLogger(a.agent).info("%s", r)
        except Exception:
            logging.getLogger(a.agent).exception("step failed; continuing")
        if a.once:
            break
        time.sleep(a.interval)


if __name__ == "__main__":
    main()
