// LIVE two-chain acceptance test. Usage (after deploy + wire + LOCK on both chains, and ccip_preflight passes on both):
//   ORIGIN=sepolia DEST=baseSepolia npx hardhat run scripts/testnet_roundtrip.js --network hardhat
// Needs DEPLOYER_PRIVATE_KEY + RPC_* env, testnet ETH on both chains (the solver pays the CCIP fee in native ETH on DEST).
// Flow: user locks pUSD on ORIGIN -> solver pays recipient on DEST -> CCIP message -> escrow released to solver on ORIGIN.
// It asserts balances at each step, polls until settlement (default 45 min), and writes reports/roundtrip-<ts>.json.
const hre = require("hardhat"); const fs = require("fs"); const path = require("path");
const { ethers } = hre;
const dep = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, `../deployments/${n}.json`)));
const U = (n) => ethers.parseUnits(String(n), 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function side(name) {
  const url = hre.config.networks[name]?.url; if (!url) throw new Error(`no RPC configured for ${name}`);
  const provider = new ethers.JsonRpcProvider(url); const w = new ethers.Wallet(process.env.DEPLOYER_PRIVATE_KEY, provider); const d = dep(name);
  const at = async (n, a) => new ethers.Contract(a, (await hre.artifacts.readArtifact(n)).abi, w);
  return { name, w, d, provider, settler: await at("IntentSettler", d.settler), token: await at("MockERC20", d.testToken) };
}
(async () => {
  const O = await side(process.env.ORIGIN), D = await side(process.env.DEST);
  const rep = { origin: O.name, dest: D.name, startedAt: new Date().toISOString(), steps: [] };
  const step = (s, x = {}) => { rep.steps.push({ s, ...x }); console.log(s, JSON.stringify(x, (_, v) => typeof v === "bigint" ? v.toString() : v)); };
  const recipient = ethers.Wallet.createRandom().address, amt = U(1000), out = U(995);
  await (await O.token.mint(O.w.address, amt)).wait(); await (await D.token.mint(D.w.address, out)).wait(); step("minted test tokens");
  await (await O.token.approve(O.d.settler, amt)).wait();
  const dl = (await O.provider.getBlock("latest")).timestamp + 3600;
  const od = ethers.AbiCoder.defaultAbiCoder().encode(["tuple(address,uint256,address,uint256,address,uint256)"], [[O.d.testToken, amt, D.d.testToken, out, recipient, D.d.chainId]]);
  const rc = await (await O.settler.open({ fillDeadline: dl, orderDataType: await O.settler.TRANSFER_INTENT_TYPE(), orderData: od })).wait();
  const ev = rc.logs.map((l) => { try { return O.settler.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "Open");
  const orderId = ev.args[0]; const originData = ev.args[1].fillInstructions[0].originData; step("order opened", { orderId, tx: rc.hash });
  await (await D.token.approve(D.d.settler, out)).wait();
  const fee = await D.settler.quoteFill(O.d.chainId);
  const fr = await (await D.settler.fill(orderId, originData, ethers.AbiCoder.defaultAbiCoder().encode(["address"], [O.w.address]), { value: (fee * 12n) / 10n })).wait();
  step("filled on destination; CCIP message sent", { tx: fr.hash, fee, track: "https://ccip.chain.link  (search the fill tx hash)" });
  if ((await D.token.balanceOf(recipient)) !== out) throw new Error("recipient did not receive the output on DEST");
  const before = await O.token.balanceOf(O.w.address); const deadline = Date.now() + Number(process.env.WAIT_MIN || 45) * 60000;
  while (Date.now() < deadline) { const st = (await O.settler.orders(orderId))[0]; if (st === 2n) break; await sleep(30000); process.stdout.write("."); }
  const st = (await O.settler.orders(orderId))[0];
  if (st !== 2n) throw new Error("not settled before timeout; funds remain safe: user can refund after fillDeadline + grace");
  const gain = (await O.token.balanceOf(O.w.address)) - before; const fee30 = (amt * BigInt(await O.settler.protocolFeeBps())) / 10000n;
  if (gain !== amt - fee30) throw new Error(`solver payout mismatch: ${gain}`);
  step("SETTLED on origin", { solverReceived: gain }); rep.ok = true; rep.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.join(__dirname, "../reports"), { recursive: true });
  fs.writeFileSync(path.join(__dirname, `../reports/roundtrip-${Date.now()}.json`), JSON.stringify(rep, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));
  console.log("\nROUNDTRIP PASSED");
})().catch((e) => { console.error("\nROUNDTRIP FAILED:", e.message); process.exit(1); });
