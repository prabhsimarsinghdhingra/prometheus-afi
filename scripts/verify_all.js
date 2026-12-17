// OPTIONAL: publish source code on Etherscan/Basescan so anyone can read it. Needs a free API key (one Etherscan key works for both).
//   npm i -D @nomicfoundation/hardhat-verify@^2
//   ETHERSCAN_API_KEY=... npx hardhat run scripts/verify_all.js --network sepolia      (then --network baseSepolia)
const hre = require("hardhat"); const fs = require("fs"); const path = require("path"); const { v3Basic } = require("./lib/ccip_args");
(async () => {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, `../deployments/${hre.network.name}.json`)));
  const fee = d.feeRecipient;
  const list = [
    ["PrismRegistry", d.registry, []], ["PrometheusMarket", d.market, [d.registry, fee, 1000]], ["CollateralLedger", d.ledger, []],
    ["SyntheticMarket", d.synthetic, [fee, 10]], ["NettingSettlement", d.netting, []],
    ["CCIPMessenger", d.messenger, [require("../config/chains.json")[hre.network.name].ccip.router, process.env.CCIP_EXTRA_ARGS || v3Basic(300000)]],
    ["IntentSettler", d.settler, [d.messenger, fee, 30, 3600, 0]], ["MockERC20", d.testToken, ["Prometheus Test USD", "pUSD", 6]],
    ["MultiSourceOracle", d.testOracle, [d.testFeeds, 2, 604800, 3000]], ...d.testFeeds.map((f) => ["MockRatioFeed", f, []]),
  ];
  for (const [name, address, args] of list) {
    try { await hre.run("verify:verify", { address, constructorArguments: args }); console.log("verified", name, address); }
    catch (e) { console.log(/already verified/i.test(e.message) ? "already verified" : "FAILED", name, address, "-", e.message.split("\n")[0]); }
  }
})();
