// Redeploys ONLY the CCIP messenger + intent settler on one chain (everything else stays), e.g. to change the message format.
// Usage: [CCIP_EXTRA_ARGS=0x...] npx hardhat run scripts/redeploy_ccip.js --network sepolia
// Afterwards re-run scripts/wire.js on BOTH chains (the settlers have new addresses) and ccip_preflight.js, then lock.
const hre = require("hardhat"); const fs = require("fs"); const path = require("path");
const chains = require("../config/chains.json"); const { v3Basic } = require("./lib/ccip_args");
(async () => {
  const { ethers, network } = hre; const f = path.join(__dirname, `../deployments/${network.name}.json`); const d = JSON.parse(fs.readFileSync(f));
  const cfg = chains[network.name]; if (!cfg?.ccip) throw new Error("no CCIP config for this network");
  const dep = async (n, ...a) => { const c = await (await ethers.getContractFactory(n)).deploy(...a); await c.waitForDeployment(); console.log(n, await c.getAddress()); return c; };
  const m = await dep("CCIPMessenger", cfg.ccip.router, process.env.CCIP_EXTRA_ARGS || v3Basic(300000));
  const s = await dep("IntentSettler", await m.getAddress(), d.feeRecipient, Number(process.env.INTENT_FEE_BPS || 30), 3600, 0);
  await (await m.bindSettler(await s.getAddress())).wait();
  d.previous = { ...(d.previous || {}), messenger: d.messenger, settler: d.settler, replacedAt: new Date().toISOString() };
  d.messenger = await m.getAddress(); d.settler = await s.getAddress(); d.messengerType = "ccip"; d.settlerDeployBlock = await ethers.provider.getBlockNumber();
  fs.writeFileSync(f, JSON.stringify(d, null, 2)); console.log("updated", f);
})().catch((e) => { console.error(e); process.exit(1); });
