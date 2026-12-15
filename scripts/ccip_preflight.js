// Usage: REMOTE=baseSepolia npx hardhat run scripts/ccip_preflight.js --network sepolia
// Read-only. Run on BOTH chains (swap names) before the first live transfer. Exits non-zero on any FAIL.
const hre = require("hardhat"); const fs = require("fs"); const path = require("path");
const chains = require("../config/chains.json"); const { preflight, report, passed } = require("./lib/ccip_preflight");
const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../deployments/${n}.json`)));
(async () => {
  const { ethers, network } = hre; const me = load(network.name); const rn = process.env.REMOTE; const r = load(rn);
  if (me.messengerType !== "ccip") throw new Error("this deployment uses a mock messenger");
  const checks = await preflight({ provider: ethers.provider, ethers, expectedRouter: chains[network.name].ccip.router,
    messenger: await ethers.getContractAt("CCIPMessenger", me.messenger), settler: await ethers.getContractAt("IntentSettler", me.settler),
    remote: { chainId: r.chainId, selector: chains[rn].ccip.selector, messenger: r.messenger, settler: r.settler } });
  console.log(report(checks)); process.exit(passed(checks) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
