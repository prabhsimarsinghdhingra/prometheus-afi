// Usage: [LOAN_ASSET=0x.. COLLATERAL=0x.. PRICE_ORACLE=0x..] npx hardhat run scripts/deploy_credit.js --network <name>
// Deploys a CreditMarket for one (loan asset, collateral) pair on top of the chain's ledger + protection market.
// On non-mainnet networks, missing assets/oracle are created as test mocks.
const hre = require("hardhat");
const fs = require("fs");
const path = require("path");
async function main() {
  const { ethers, network } = hre;
  const f = path.join(__dirname, `../deployments/${network.name}.json`);
  const d = JSON.parse(fs.readFileSync(f));
  const dep = async (n, ...a) => { const c = await (await ethers.getContractFactory(n)).deploy(...a); await c.waitForDeployment(); return c; };
  const out = {};
  let loan = process.env.LOAN_ASSET || d.testToken;
  let coll = process.env.COLLATERAL, oracle = process.env.PRICE_ORACLE;
  if (!coll || !oracle) {
    if (["mainnet", "base", "arbitrum", "optimism"].includes(network.name)) throw new Error("set COLLATERAL and PRICE_ORACLE on mainnets");
    coll = await (await dep("MockERC20", "Test Collateral", "tCOL", 6)).getAddress();
    const feed = await dep("MockRatioFeed"); await (await feed.set(ethers.parseUnits("2000", 18))).wait();
    oracle = await (await dep("MultiSourceOracle", [await feed.getAddress()], 1, 90 * 86400, 10000)).getAddress();
    out.collateral = coll; out.priceFeed = await feed.getAddress();
  }
  const credit = await dep("CreditMarket", { loanAsset: loan, collateralAsset: coll, priceOracle: oracle, ledger: d.ledger, protection: d.market,
    ltvBps: 5000, hardCapBps: 9000, liqThresholdBps: 8000, protectionHaircutBps: 3000, rateBps: Number(process.env.RATE_BPS || 1000),
    liquidationBonusBps: 500, maxDuration: 30 * 86400, grace: 86400 });
  out.market = await credit.getAddress(); out.loanAsset = loan; out.collateralAsset = coll; out.priceOracle = oracle;
  d.credit = out; fs.writeFileSync(f, JSON.stringify(d, null, 2));
  console.log("CreditMarket", out.market);
}
main().catch((e) => { console.error(e); process.exit(1); });
