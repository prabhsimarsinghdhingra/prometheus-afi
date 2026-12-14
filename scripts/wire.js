// Usage: REMOTES=baseSepolia,arbitrumSepolia [LOCK=1] npx hardhat run scripts/wire.js --network sepolia
// Registers the sibling deployments as trusted remotes (settler + messenger + CCIP selector), then optionally
// locks the bootstrap so NO admin power remains. Run once per chain after all chains are deployed.
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");
const chains = require("../config/chains.json");
const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../deployments/${n}.json`)));

async function main() {
  const { ethers, network } = hre;
  const me = load(network.name);
  const remotes = (process.env.REMOTES || "").split(",").filter(Boolean);
  if (!remotes.length) throw new Error("set REMOTES=a,b,c");
  const settler = await ethers.getContractAt("IntentSettler", me.settler);
  const messenger = await ethers.getContractAt(me.messengerType === "ccip" ? "CCIPMessenger" : "MockMessenger", me.messenger);
  for (const r of remotes) {
    const d = load(r);
    console.log(`wiring ${network.name} -> ${r} (${d.chainId})`);
    await (await settler.configureRemote(d.chainId, d.settler)).wait();
    if (me.messengerType === "ccip") {
      const sel = chains[r].ccip.selector;
      await (await messenger.configure(d.chainId, sel, d.messenger)).wait();
    }
  }
  if (process.env.LOCK === "1") {
    await (await settler.lock()).wait();
    if (me.messengerType === "ccip") await (await messenger.lock()).wait();
    console.log("bootstrap LOCKED: no admin remains");
  } else console.log("not locked yet (set LOCK=1 once every chain is wired)");
}
main().catch((e) => { console.error(e); process.exit(1); });
