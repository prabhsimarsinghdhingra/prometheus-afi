const { ethers, network } = require("hardhat");
const increase = async (s) => { await network.provider.send("evm_increaseTime", [s]); await network.provider.send("evm_mine"); };
const now = async () => (await ethers.provider.getBlock("latest")).timestamp;
const U = (n) => ethers.parseUnits(String(n), 6);
const R = (x) => ethers.parseUnits(String(x), 18);
// keeper logic: all quote indices sorted by (rate asc, idx asc)
async function sortedOrder(market, id, t) {
  const n = Number(await market.quotesLength(id, t));
  const qs = [];
  for (let i = 0; i < n; i++) qs.push({ i, r: Number((await market.getQuote(id, t, i)).rateBps) });
  qs.sort((a, b) => a.r - b.r || a.i - b.i);
  return qs.map((q) => q.i);
}
module.exports = { increase, now, U, R, sortedOrder };
