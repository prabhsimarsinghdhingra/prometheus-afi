# Put on GitHub, deploy to testnets, host the agents

## 1. GitHub
```bash
cd prometheus
git init && git add -A && git commit -m "PROMETHEUS v0.1"
gh repo create prometheus-afi --public --source=. --push     # or: git remote add origin <url> && git push -u origin main
```
CI (`.github/workflows/ci.yml`) then runs contract tests, Python tests and the full two-chain demo.

## 2. Testnet deploy (Sepolia + Base Sepolia, real CCIP)
```bash
cp .env.example .env     # fill DEPLOYER_PRIVATE_KEY (fresh testnet key), RPC_SEPOLIA, RPC_BASE_SEPOLIA
# fund the key with testnet ETH on both chains (faucets); CCIP fees are paid in native ETH by solvers
npx hardhat run scripts/deploy.js --network sepolia
npx hardhat run scripts/deploy.js --network baseSepolia
REMOTES=baseSepolia npx hardhat run scripts/wire.js --network sepolia
REMOTES=sepolia     npx hardhat run scripts/wire.js --network baseSepolia
# verify addresses, then irreversibly remove admin power on each chain:
LOCK=1 REMOTES=baseSepolia npx hardhat run scripts/wire.js --network sepolia
LOCK=1 REMOTES=sepolia     npx hardhat run scripts/wire.js --network baseSepolia
```
Addresses land in `deployments/<network>.json`; commit them.
Optional credit pool (creates test collateral + price feed on testnets): `npx hardhat run scripts/deploy_credit.js --network sepolia`. On real assets set `LOAN_ASSET`, `COLLATERAL`, `PRICE_ORACLE`.

## 3. Host the agents (backend workers only)
```bash
cp config.example.json config.json        # fill token addresses from deployments/*.json
node scripts/export-abis.js               # ABIs are baked into the image
docker compose up -d --build              # keeper, underwriter, solver, indexer
```
Any host that runs Docker works: a $5 VPS, Fly.io (`fly launch --no-deploy`, one app per worker, secrets via `fly secrets set AGENT_PRIVATE_KEY=...`), Railway or Render (Background Worker, start command `python -m prometheus.cli keeper --config config.json --chain sepolia`).
Use a dedicated agent wallet, fund with small testnet balances, and ideally route it through a `MandateAccount`.

## 4. Demo script (5 minutes)
1. `bash scripts/local_demo.sh` live: shows auction, depeg payout waterfall and cross-chain transfer.
2. Show the same flow on testnets: mint `pUSD` (open faucet), originate a series with `python/prometheus/agents/originator.py`, watch `docker compose logs -f keeper underwriter solver`.
3. Show the tests (`npx hardhat test`) and `docs/ARCHITECTURE.md` limitations.
