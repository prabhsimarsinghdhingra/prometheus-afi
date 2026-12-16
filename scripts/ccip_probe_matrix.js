// Read-only matrix: which (destination lane, fee token, message shape) does the live CCIP router quote?
// Usage:  NET=sepolia node scripts/ccip_probe_matrix.js        (also: NET=baseSepolia)
const { ethers } = require("ethers");
const fs = require("fs");
const { v3Basic, v2 } = require("./lib/ccip_args");
const NET = process.env.NET || "sepolia";
const cfg = {
  sepolia: { rpc: process.env.RPC_SEPOLIA, router: "0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59", link: "0x779877A7B0D9E8603169DdbD7836e478b4624789",
    lanes: { baseSepolia: "10344971235874465080", arbitrumSepolia: "3478487238524512106", optimismSepolia: "5224473277236331295" } },
  baseSepolia: { rpc: process.env.RPC_BASE_SEPOLIA, router: "0xD3b06cEbF099CE7DA4AcCf578aaebFDBd6e88a93", link: "0xE4aB69C077896252FAFBD49EFD26B5D171A32410",
    lanes: { sepolia: "16015286601757825753" } },
}[NET];
const abi = ethers.AbiCoder.defaultAbiCoder();
const MSG = "(bytes receiver,bytes data,(address token,uint256 amount)[] tokenAmounts,address feeToken,bytes extraArgs)";
(async () => {
  const p = new ethers.JsonRpcProvider(cfg.rpc);
  const router = new ethers.Contract(cfg.router, [`function getFee(uint64,${MSG}) view returns (uint256)`, "function getOnRamp(uint64) view returns (address)",
    "function isChainSupported(uint64) view returns (bool)", "function getSupportedTokens(uint64) view returns (address[])"], p);
  const mine = JSON.parse(fs.readFileSync(`deployments/${NET}.json`));
  const eoa = "0x000000000000000000000000000000000000dEaD", contract = mine.registry; // a contract that exists on this chain
  const shapes = {
    "bare: EOA receiver, no data, gas 0, V3": { receiver: eoa, data: "0x", extra: v3Basic(0) },
    "tutorial-like: contract receiver, abi.encode(string), gas 200000, V3": { receiver: contract, data: abi.encode(["string"], ["hello"]), extra: v3Basic(200000) },
    "tutorial-like but legacy V2 args": { receiver: contract, data: abi.encode(["string"], ["hello"]), extra: v2(200000) },
    "my real message shape (settler payload), V3": { receiver: mine.messenger, data: abi.encode(["address", "address", "bytes"], [mine.settler, mine.settler, abi.encode(["bytes32", "address"], [ethers.ZeroHash, ethers.ZeroAddress])]), extra: v3Basic(300000) },
  };
  for (const [lane, sel] of Object.entries(cfg.lanes)) {
    let onramp = "?", sup = "?";
    try { sup = await router.isChainSupported(sel); onramp = await router.getOnRamp(sel); } catch (e) { onramp = "ERR " + (e.shortMessage || e.message); }
    console.log(`\n=== ${NET} -> ${lane}   supported=${sup} onRamp=${onramp}`);
    for (const [fname, fee] of [["native", ethers.ZeroAddress], ["LINK", cfg.link]]) {
      for (const [sname, s] of Object.entries(shapes)) {
        const msg = { receiver: abi.encode(["address"], [s.receiver]), data: s.data, tokenAmounts: [], extraArgs: s.extra, feeToken: fee };
        try { const f = await router.getFee(sel, msg); console.log(`  OK     fee=${fname.padEnd(6)} ${sname}  -> ${ethers.formatEther(f)}`); }
        catch (e) { console.log(`  REVERT fee=${fname.padEnd(6)} ${sname}  (${(e.shortMessage || e.message).slice(0, 60)})`); }
      }
    }
  }
})();
