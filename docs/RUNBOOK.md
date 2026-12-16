# PROMETHEUS runbook: from zero to a live two-chain testnet demo

Works on Linux, macOS, or Windows via WSL2. Every command below was exercised locally except the steps marked **[LIVE]**, which need real
testnets and that I could not run. Testnets only: the code is unaudited.

## 0. Prerequisites
```bash
node -v      # needs >= 20
python3 -V   # needs >= 3.10
git --version
# optional: docker --version   (for hosting the agents)   gh --version (GitHub CLI)
```
You also need: a **brand-new wallet used only for testnets** (never a wallet that holds real funds), a free RPC key for Sepolia and Base Sepolia
(Alchemy / Infura / any provider), and testnet ETH on **both** chains from public faucets (the same address works on both).

## 1. Unpack and prove it works locally (about 2 minutes)
```bash
mkdir prometheus && cd prometheus
unzip ../prometheus-afi.zip            # the zip has no top-level folder, so unzip into your own
npm ci
bash scripts/local_demo.sh             # two local chains: auction, depeg payout, cross-chain transfer, credit default, netting, discovery
npx hardhat test                       # expect: 44 passing
. .venv/bin/activate && (cd python && python -m pytest -q)   # expect: 14 passed
```
Success = the demo ends with `DONE: risk market, cross-chain intents, protected credit, ...`.

## 2. Put it on GitHub
```bash
git status                                  # the zip already contains a git history
gh repo create prometheus-afi --public --source=. --remote=origin --push
# no gh CLI?  create an empty repo on github.com, then:
# git branch -M main && git remote add origin https://github.com/<you>/prometheus-afi.git && git push -u origin main
```
GitHub Actions (`.github/workflows/ci.yml`) now runs contract tests, Python tests and the full demo. Wait for green before continuing.

## 3. Configure secrets
```bash
cp .env.example .env
nano .env     # fill: DEPLOYER_PRIVATE_KEY=0x<64 hex>   RPC_SEPOLIA=https://...   RPC_BASE_SEPOLIA=https://...
              #       AGENT_PRIVATE_KEY= (can be the same key for a demo)
set -a; . ./.env; set +a               # load into this shell (repeat in every new terminal)
node -e "const {ethers}=require('ethers');console.log(new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY).address)"   # fund THIS address on both chains
```
`.env` is git-ignored. Never commit it.

## 4. Deploy to both chains [LIVE]
```bash
npx hardhat run scripts/deploy.js --network sepolia
npx hardhat run scripts/deploy.js --network baseSepolia
# optional credit pool (test collateral + price feed are created automatically on testnets)
npx hardhat run scripts/deploy_credit.js --network sepolia
git add deployments && git commit -m "testnet deployments" && git push
```
Each run prints contract addresses and writes `deployments/<network>.json`.

## 5. Wire the chains, verify, then lock [LIVE]
```bash
REMOTES=baseSepolia npx hardhat run scripts/wire.js --network sepolia
REMOTES=sepolia     npx hardhat run scripts/wire.js --network baseSepolia
REMOTE=baseSepolia  npx hardhat run scripts/ccip_preflight.js --network sepolia
REMOTE=sepolia      npx hardhat run scripts/ccip_preflight.js --network baseSepolia
```
Preflight must show no `FAIL` lines (two `WARN ... not locked` lines are expected). If the router address, selector or any lane check fails, fix
`config/chains.json` against https://docs.chain.link/ccip/directory and redeploy. Only when everything passes, **irreversibly remove admin power**:
```bash
LOCK=1 REMOTES=baseSepolia npx hardhat run scripts/wire.js --network sepolia
LOCK=1 REMOTES=sepolia     npx hardhat run scripts/wire.js --network baseSepolia
REMOTE=baseSepolia npx hardhat run scripts/ccip_preflight.js --network sepolia     # now no warnings
```

### 5b. If `ccip_preflight.js` shows `FAIL fee quote works for this route`
CCIP lanes now run CCIP 2.0, whose preferred message format is `GenericExtraArgsV3`. Find what the live router accepts (read-only, free):
```bash
NET=sepolia REMOTE=baseSepolia node scripts/ccip_fee_probe.js
NET=baseSepolia REMOTE=sepolia node scripts/ccip_fee_probe.js
```
Then redeploy only the messenger + settler with the accepted format and re-wire (extraArgs is stored in the messenger and can only be changed before `lock()`):
```bash
npx hardhat run scripts/redeploy_ccip.js --network sepolia        # optional: CCIP_EXTRA_ARGS=0x... to override the default V3
npx hardhat run scripts/redeploy_ccip.js --network baseSepolia
REMOTES=baseSepolia npx hardhat run scripts/wire.js --network sepolia
REMOTES=sepolia     npx hardhat run scripts/wire.js --network baseSepolia
```

## 6. Live cross-chain round trip [LIVE]
```bash
ORIGIN=sepolia DEST=baseSepolia npx hardhat run scripts/testnet_roundtrip.js --network hardhat
```
Locks 1,000 test tokens on Sepolia, pays 995 to a fresh recipient on Base Sepolia, waits for the CCIP message (up to 45 min; override with
`WAIT_MIN=90`), asserts the solver was paid on Sepolia, and writes `reports/roundtrip-<time>.json`. Track the message at https://ccip.chain.link by
searching the fill transaction hash. Run it again in the other direction (swap ORIGIN/DEST). Commit the reports.

## 7. Run a full risk market on a testnet [LIVE]
```bash
node scripts/export-abis.js
python3 -m venv .venv && . .venv/bin/activate && pip install -r python/requirements.txt
cp config.example.json config.json
```
Edit `config.json`: keep the `chains` block as is and fill the token addresses, or generate it:
```bash
T1=$(node -p "require('./deployments/sepolia.json').testToken"); T2=$(node -p "require('./deployments/baseSepolia.json').testToken")
cat > config.json <<JSON
{ "chains": {
    "sepolia":     { "rpc": "\${RPC_SEPOLIA}",      "deployment": "deployments/sepolia.json" },
    "baseSepolia": { "rpc": "\${RPC_BASE_SEPOLIA}", "deployment": "deployments/baseSepolia.json" } },
  "agents": {
    "solver": { "allowed_tokens": ["$T1", "$T2"], "max_per_fill": 10000000000, "max_total": 50000000000, "min_profit_bps": 5 },
    "underwriter": { "tranche": 2, "p_event_annual": 0.05, "capacity_per_series": 70000000000, "max_per_series": 100000000000,
                     "max_total": 200000000000, "min_rate_bps": 100, "edge_bps": 10, "allowed_tokens": ["$T1"] } } }
JSON
```
Then drive the whole lifecycle (`cd python`; each line is one step):
```bash
cd python
D="python demo_testnet.py --config ../config.json --chain sepolia"
$D originate --amount 100000 --days 30 --auction-seconds 600     # new protection market, 10-minute auction
$D auction                                                       # agents quote all three tranches
sleep 650                                                        # wait for the auction to end
python -m prometheus.cli keeper --config ../config.json --chain sepolia --once   # finalizes -> Active
$D buy --amount 100000                                           # buy $100k of cover
$D depeg --ratio 0.88                                            # simulate the depeg on the TEST feeds
python -m prometheus.cli keeper --config ../config.json --chain sepolia --once   # starts the breach clock
sleep 3700                                                       # observation window (1 hour)
python -m prometheus.cli keeper --config ../config.json --chain sepolia --once   # triggers the payout
$D status                                                        # state=Settled, payout=46,666.67
$D claim                                                         # buyer + underwriters collect
$D restore                                                       # feeds back to 1.0
```
Local rehearsal (instant, no waiting): start `npx hardhat node`, deploy with `--network local`, then use `--config ../config.local.json --chain local`
and the `warp --seconds N` command instead of `sleep`.

## 8. Host the agents (always-on backend)
Option A: Docker on any VPS (a $5 machine is enough)
```bash
docker compose up -d --build         # keeper, underwriter, solver, indexer
docker compose logs -f keeper solver # watch them
docker compose down                  # stop
```
Option B: no Docker (tmux/screen/systemd)
```bash
set -a; . ./.env; set +a; cd python; . ../.venv/bin/activate
python -m prometheus.cli keeper      --config ../config.json --chain sepolia
python -m prometheus.cli solver      --config ../config.json
python -m prometheus.cli underwriter --config ../config.json --chain sepolia
python -m prometheus.cli indexer     --config ../config.json --chain sepolia     # writes prometheus.db (SQLite)
```
Option C: Fly.io / Railway / Render: create one worker per agent, command `python -m prometheus.cli keeper --config config.json --chain sepolia`, and set
`AGENT_PRIVATE_KEY`, `RPC_SEPOLIA`, `RPC_BASE_SEPOLIA` as the platform's secrets. Fund the agent wallet with testnet ETH on every chain it serves; the
solver also needs test tokens on the destination chain (`$D faucet --amount 5000` on each chain).

Query what the indexer saw: `sqlite3 python/prometheus.db "select chain,name,count(*) from events group by 1,2;"`

## 9. Demo script (5 minutes)
1. `bash scripts/local_demo.sh` (the whole story, offline). 2. Show the green CI run on GitHub. 3. Show `reports/roundtrip-*.json` from the live
cross-chain transfer. 4. Run the section 7 sequence live with `--auction-seconds 120` and a short `observation_window` if you edited the spec, or show the
recorded `status` output. 5. Open `docs/SECURITY.md` and `docs/ARCHITECTURE.md` to discuss limits honestly.

## 10. Troubleshooting
| Symptom | Fix |
|---|---|
| `HH8` / invalid private key | `DEPLOYER_PRIVATE_KEY` must be `0x` plus 64 hex characters |
| `insufficient funds` | Fund the address from step 3 on that chain |
| Preflight `router supports the destination selector` fails | Wrong selector/router in `config/chains.json`; verify against Chainlink's CCIP directory and redeploy |
| Roundtrip stays pending | CCIP can take 10-30 min; funds are safe. After `fillDeadline` + 1h the user can call `refund(orderId)` on the origin settler |
| `cannot reach RPC` | Run `set -a; . ./.env; set +a` in this terminal and check the URL |
| Keeper logs `WrongState` | Another keeper acted first, or the auction has not ended yet; harmless |
| Solver skips orders | Needs test tokens + ETH on the destination chain and the token in `allowed_tokens` |
| `ModuleNotFoundError: prometheus` | Run python commands from the `python/` directory |
| Missing ABI files | `node scripts/export-abis.js` after any contract change |

## 11. Before anything touches real money
Independent audits (two), formal verification of the invariants in `docs/SECURITY.md`, a legal opinion per product and jurisdiction
(`docs/LEGAL_BRIEF.md`), a public bug bounty, hard exposure caps, and a second live CCIP soak test of at least several days.
`deploy.js` refuses mainnet unless you set `I_UNDERSTAND_UNAUDITED=yes`; do not set it before those are done.
