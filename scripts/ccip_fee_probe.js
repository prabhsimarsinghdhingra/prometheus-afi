// Read-only: asks the live CCIP router for a fee quote using several message formats (no transactions, no cost).
// Usage: NET=sepolia REMOTE=baseSepolia node scripts/ccip_fee_probe.js
const { ethers } = require("ethers");
const fs = require("fs");
const chains = require("../config/chains.json");
const { v3Basic, v2 } = require("./lib/ccip_args");
const { NET, REMOTE } = process.env;
const urls = { sepolia: process.env.RPC_SEPOLIA, baseSepolia: process.env.RPC_BASE_SEPOLIA };
const dep = (n) => JSON.parse(fs.readFileSync(`deployments/${n}.json`));
const abi = ethers.AbiCoder.defaultAbiCoder();
(async () => {
  const me = dep(NET), r = dep(REMOTE), sel = chains[REMOTE].ccip.selector;
  const p = new ethers.JsonRpcProvider(urls[NET]);
  const c = new ethers.Contract(chains[NET].ccip.router, ["function getFee(uint64,(bytes receiver,bytes data,(address token,uint256 amount)[] tokenAmounts,address feeToken,bytes extraArgs)) view returns (uint256)"], p);
  const data = abi.encode(["address", "address", "bytes"], [me.settler, me.settler, abi.encode(["bytes32", "address"], [ethers.ZeroHash, ethers.ZeroAddress])]);
  const variants = {
    "V3 basic gas=300000 finality=default (recommended on 2.0)": v3Basic(300000),
    "V3 basic gas=200000 finality=default": v3Basic(200000),
    "V2 gas=300000 outOfOrder=false": v2(300000, false),
    "V2 gas=300000 outOfOrder=true": v2(300000, true),
    "empty extraArgs": "0x",
  };
  for (const [label, extra] of Object.entries(variants)) {
    const msg = { receiver: abi.encode(["address"], [r.messenger]), data, tokenAmounts: [], extraArgs: extra, feeToken: ethers.ZeroAddress };
    try { console.log("OK    ", label.padEnd(58), ethers.formatEther(await c.getFee(sel, msg)), "native"); }
    catch (e) { console.log("REVERT", label.padEnd(58), e.shortMessage || e.message); }
  }
})();
