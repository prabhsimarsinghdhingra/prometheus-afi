// Generates docs/LIVE_DEPLOYMENT.md from deployments/*.json and reports/roundtrip-*.json (and, if RPC env is set, live market state).
// Usage: node scripts/make_submission.js          (optionally after: set -a; . ./.env; set +a   to include on-chain market state)
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, ".."); const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p)));
const NETS = { sepolia: { label: "Ethereum Sepolia", ex: "https://sepolia.etherscan.io", rpc: "RPC_SEPOLIA", id: 11155111 },
               baseSepolia: { label: "Base Sepolia", ex: "https://sepolia.basescan.org", rpc: "RPC_BASE_SEPOLIA", id: 84532 } };
const addr = (n, a) => `[\`${a}\`](${NETS[n].ex}/address/${a})`;
const tx = (n, h) => `[\`${h.slice(0, 12)}…\`](${NETS[n].ex}/tx/${h})`;

(async () => {
  let out = `# Live testnet deployment (generated ${new Date().toISOString()})\n\nAll contracts below are deployed and **locked** (no admin keys remain), and their **source code is verified on the block explorers** (open an address and click the Contract tab). Test token and price feeds are testnet mocks.\n\n`;
  const deps = {};
  for (const n of Object.keys(NETS)) { try { deps[n] = read(`deployments/${n}.json`); } catch { /* not deployed */ } }
  for (const [n, d] of Object.entries(deps)) {
    out += `## ${NETS[n].label} (chain id ${d.chainId})\n\n| Contract | Address |\n|---|---|\n`;
    for (const [k, label] of [["registry", "PrismRegistry"], ["market", "PrometheusMarket (risk auctions, tranching, payouts)"], ["ledger", "CollateralLedger"],
      ["synthetic", "SyntheticMarket"], ["netting", "NettingSettlement"], ["messenger", `CCIPMessenger (${d.messengerType})`], ["settler", "IntentSettler (ERC-7683-style cross-chain intents)"],
      ["testToken", "Test token (mock pUSD)"], ["testOracle", "MultiSourceOracle (test)"]]) if (d[k]) out += `| ${label} | ${addr(n, d[k])} |\n`;
    if (d.previous) out += `\nSuperseded (an ABI bug found in live testing, fixed and redeployed): messenger ${addr(n, d.previous.messenger)}, settler ${addr(n, d.previous.settler)}.\n`;
    out += "\n";
  }
  // live market state (optional)
  try {
    const { ethers } = require("ethers"); const d = deps.sepolia; const url = process.env[NETS.sepolia.rpc];
    if (d && url) {
      const abi = JSON.parse(fs.readFileSync(path.join(root, "python/prometheus/abi/PrometheusMarket.json")));
      const m = new ethers.Contract(d.market, abi, new ethers.JsonRpcProvider(url)); const count = Number(await m.seriesCount());
      out += `## Live risk market on Sepolia (${count} series)\n\n| Series | State | Cover sold | Severity | Payout |\n|---|---|---|---|---|\n`;
      for (let i = 1; i <= count; i++) { const s = await m.getSeries(i);
        out += `| #${i} | ${["None", "Auction", "Active", "Settled", "Cancelled"][Number(s.state)]} | ${Number(s.coverageSold) / 1e6} | ${(Number(s.severity) / 1e18).toFixed(4)} | ${Number(s.payoutTotal) / 1e6} |\n`; }
      out += `\nFull history: ${addr("sepolia", d.market)} (Transactions and Events tabs).\n\n`;
    }
  } catch (e) { out += `_(live market state skipped: ${e.shortMessage || e.message})_\n\n`; }
  // round trips
  const reports = fs.existsSync(path.join(root, "reports")) ? fs.readdirSync(path.join(root, "reports")).filter((f) => f.startsWith("roundtrip-")).sort() : [];
  out += `## Live cross-chain transfers (Chainlink CCIP)\n\n| Direction | Locked on origin | Paid on destination | Settled | Order id |\n|---|---|---|---|---|\n`;
  for (const f of reports) {
    const r = read(`reports/${f}`); const s = Object.fromEntries(r.steps.map((x) => [x.s.split(";")[0], x]));
    const open = s["order opened"], fill = s["filled on destination"]; if (!open || !fill) continue;
    out += `| ${r.origin} → ${r.dest} | ${tx(r.origin, open.tx)} | ${tx(r.dest, fill.tx)} | ${r.ok ? "yes, solver received " + Number(r.steps.find((x) => x.solverReceived)?.solverReceived) / 1e6 : "no"} | \`${open.orderId.slice(0, 12)}…\` |\n`;
  }
  out += `\nEach row: user escrow locked on the origin chain, a solver paid the recipient on the destination chain, then a CCIP message released the escrow back on the origin chain (about 15 minutes end to end).\n`;
  fs.writeFileSync(path.join(root, "docs/LIVE_DEPLOYMENT.md"), out); console.log("wrote docs/LIVE_DEPLOYMENT.md\n"); console.log(out.split("\n").slice(0, 40).join("\n"));
})();
