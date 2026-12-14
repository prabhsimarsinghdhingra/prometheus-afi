#!/usr/bin/env bash
# One command: two local EVM chains -> deploy -> wire -> run the full end-to-end demo. Needs node>=20, python>=3.10.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate && pip install -q -r python/requirements.txt
npx hardhat compile >/dev/null && node scripts/export-abis.js >/dev/null
HARDHAT_CHAIN_ID=31337 npx hardhat node --port 8545 >/tmp/node1.log 2>&1 & P1=$!
HARDHAT_CHAIN_ID=31338 npx hardhat node --port 8546 >/tmp/node2.log 2>&1 & P2=$!
trap 'kill $P1 $P2 2>/dev/null || true' EXIT
for p in 8545 8546; do for i in $(seq 1 60); do curl -s -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","method":"eth_chainId","id":1}' http://127.0.0.1:$p >/dev/null && break; sleep 1; done; done
npx hardhat run scripts/deploy.js --network local  >/dev/null
npx hardhat run scripts/deploy.js --network local2 >/dev/null
npx hardhat run scripts/deploy_credit.js --network local >/dev/null
REMOTES=local2 LOCK=1 npx hardhat run scripts/wire.js --network local  >/dev/null
REMOTES=local  LOCK=1 npx hardhat run scripts/wire.js --network local2 >/dev/null
python python/demo_local.py
