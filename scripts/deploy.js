// Usage: npx hardhat run scripts/deploy.js --network <name>
// Deploys the full PROMETHEUS stack to ONE chain and writes deployments/<name>.json.
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");
const chains = require("../config/chains.json");
const { v3Basic } = require("./lib/ccip_args");

const MAINNETS = ["mainnet", "base", "arbitrum", "optimism"];

async function main() {
  const { ethers, network } = hre;
  const name = network.name;
  const [deployer] = await ethers.getSigners();
  if (MAINNETS.includes(name) && process.env.I_UNDERSTAND_UNAUDITED !== "yes") {
    throw new Error("Refusing mainnet deploy of unaudited contracts. Set I_UNDERSTAND_UNAUDITED=yes only after an audit.");
  }
  const cfg = chains[name] || { ccip: null };
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const feeRecipient = process.env.FEE_RECIPIENT || deployer.address;
  const marketFeeBps = Number(process.env.MARKET_FEE_BPS || 1000); // 10% of premium
  const intentFeeBps = Number(process.env.INTENT_FEE_BPS || 30);   // 0.30% of input amount
  const out = { network: name, chainId, deployer: deployer.address, feeRecipient, deployedAt: new Date().toISOString() };
  const dep = async (n, ...args) => { const c = await (await ethers.getContractFactory(n)).deploy(...args); await c.waitForDeployment(); console.log(n, await c.getAddress()); return c; };

  const registry = await dep("PrismRegistry");
  const market = await dep("PrometheusMarket", await registry.getAddress(), feeRecipient, marketFeeBps);
  out.registry = await registry.getAddress();
  out.market = await market.getAddress();
  out.marketDeployBlock = await ethers.provider.getBlockNumber();
  const ledger = await dep("CollateralLedger");
  out.ledger = await ledger.getAddress();
  const synth = await dep("SyntheticMarket", feeRecipient, Number(process.env.SYNTH_FEE_BPS || 10));
  out.synthetic = await synth.getAddress();
  const netting = await dep("NettingSettlement");
  out.netting = await netting.getAddress();

  let messenger;
  if (cfg.ccip && process.env.USE_MOCK_MESSENGER !== "1") {
    messenger = await dep("CCIPMessenger", cfg.ccip.router, process.env.CCIP_EXTRA_ARGS || v3Basic(300000));
    out.messengerType = "ccip";
  } else {
    if (MAINNETS.includes(name)) throw new Error("No secure messenger configured for this network");
    messenger = await dep("MockMessenger");
    out.messengerType = "mock";
  }
  out.messenger = await messenger.getAddress();
  const settler = await dep("IntentSettler", out.messenger, feeRecipient, intentFeeBps, 3600, 0);
  out.settler = await settler.getAddress();
  await (await messenger.bindSettler(out.settler)).wait();
  out.settlerDeployBlock = await ethers.provider.getBlockNumber();

  if (!MAINNETS.includes(name)) {
    // demo assets so agents and users can play immediately on testnets / local nodes
    const tok = await dep("MockERC20", "Prometheus Test USD", "pUSD", 6);
    const feeds = [];
    for (let i = 0; i < 3; i++) feeds.push(await dep("MockRatioFeed"));
    const oracle = await dep("MultiSourceOracle", await Promise.all(feeds.map((f) => f.getAddress())), 2, 7 * 86400, 3000);
    out.testToken = await tok.getAddress();
    out.testFeeds = await Promise.all(feeds.map((f) => f.getAddress()));
    out.testOracle = await oracle.getAddress();
  }
  fs.mkdirSync(path.join(__dirname, "../deployments"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, `../deployments/${name}.json`), JSON.stringify(out, null, 2));
  console.log(`\nWrote deployments/${name}.json`);
}
main().catch((e) => { console.error(e); process.exit(1); });
