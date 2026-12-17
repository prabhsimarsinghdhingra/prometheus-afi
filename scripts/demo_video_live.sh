#!/usr/bin/env bash
# Live, read-only demo for the video (sends no transactions, costs nothing).
# Before running:  cd ~/prometheus-afi && . .venv/bin/activate && set -a && . ./.env && set +a
cd "$(dirname "$0")/.."
pause() { echo; read -r -p ">>> press Enter for the next step " _; clear; }
h() { echo "=============================================================================="; echo "$1"; echo "=============================================================================="; echo; }
clear
h "STEP 1/4  Both testnet deployments are wired together and locked (checked against the live Chainlink CCIP routers)"
REMOTE=baseSepolia npx hardhat run scripts/ccip_preflight.js --network sepolia 2>&1 | grep -v injected
echo
REMOTE=sepolia npx hardhat run scripts/ccip_preflight.js --network baseSepolia 2>&1 | grep -v injected
pause
h "STEP 2/4  The live risk market on Sepolia: auction -> protection -> depeg -> payout through the loss waterfall"
(cd python && python demo_testnet.py --config ../config.json --chain sepolia status)
echo
echo "state=Settled, severity 0.4667, payout 46,666.67 on 100,000 of cover (see the SeriesSettled event on the explorer)"
pause
h "STEP 3/4  Live cross-chain transfers through Chainlink CCIP (recorded by the acceptance script)"
node -e "
const fs=require('fs');
for (const f of fs.readdirSync('reports').filter(x=>x.startsWith('roundtrip-')).sort()) {
  const r=JSON.parse(fs.readFileSync('reports/'+f)), s=r.steps;
  console.log(r.origin+' -> '+r.dest+'   '+(r.ok?'PASSED':'FAILED'));
  console.log('   escrow locked (open tx) :', (s.find(x=>x.s==='order opened')||{}).tx);
  console.log('   paid out    (fill tx)   :', (s.find(x=>x.s.startsWith('filled'))||{}).tx);
  console.log('   escrow released to solver on origin:', Number((s.find(x=>x.solverReceived)||{}).solverReceived)/1e6, 'tokens\n');
}"
pause
h "STEP 4/4  No admin keys: the settlement contracts are locked on both chains"
node -e "
const {ethers}=require('ethers'), fs=require('fs');
(async()=>{
  for (const [n,env] of [['sepolia','RPC_SEPOLIA'],['baseSepolia','RPC_BASE_SEPOLIA']]) {
    const d=JSON.parse(fs.readFileSync('deployments/'+n+'.json')), p=new ethers.JsonRpcProvider(process.env[env]);
    const abi=['function locked() view returns (bool)'];
    const s=new ethers.Contract(d.settler,abi,p), m=new ethers.Contract(d.messenger,abi,p);
    console.log(n.padEnd(12),'IntentSettler locked =',await s.locked(),'| CCIPMessenger locked =',await m.locked());
  }
})()"
echo
echo "locked = true means nobody (including the deployer) can change the wiring or trusted remotes any more."
echo; echo "End of live demo."
