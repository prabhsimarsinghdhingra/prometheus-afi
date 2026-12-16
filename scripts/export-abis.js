// Copies compiled ABIs for the Python agents: python/prometheus/abi/*.json
const fs = require("fs"), path = require("path");
const names = { PrometheusMarket: "core/PrometheusMarket", PrismRegistry: "PrismRegistry", IntentSettler: "crosschain/IntentSettler",
  MockMessenger: "mocks/MockMessenger", MultiSourceOracle: "oracle/MultiSourceOracle", MockRatioFeed: "mocks/MockRatioFeed",
  MockERC20: "mocks/MockERC20", MandateAccount: "account/MandateAccount", CreditMarket: "core/CreditMarket", CollateralLedger: "core/CollateralLedger", SyntheticMarket: "core/SyntheticMarket", NettingSettlement: "core/NettingSettlement", ExposureLimitPolicy: "account/ExposureLimitPolicy" };
const outDir = path.join(__dirname, "../python/prometheus/abi"); fs.mkdirSync(outDir, { recursive: true });
for (const [n, p] of Object.entries(names)) {
  const a = require(`../artifacts/contracts/${p}.sol/${n}.json`);
  fs.writeFileSync(path.join(outDir, `${n}.json`), JSON.stringify(a.abi));
}
console.log("ABIs exported to", outDir);
