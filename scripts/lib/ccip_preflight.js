// Pure checks (no side effects) that a deployed IntentSettler + CCIPMessenger pair is wired correctly to one remote chain
// and that the CCIP router actually serves the route. Used by scripts/ccip_preflight.js (live) and by the test-suite (mock router).
const ZERO = "0x0000000000000000000000000000000000000000";
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function preflight({ provider, ethers, messenger, settler, expectedRouter, remote }) {
  const out = [];
  const add = (name, ok, detail = "", severity = "error") => out.push({ name, ok, detail, severity: ok ? "ok" : severity });
  const router = await messenger.router();
  add("router is the expected CCIP router", eq(router, expectedRouter), `${router} vs ${expectedRouter}`);
  add("router has contract code", (await provider.getCode(router)) !== "0x");
  add("messenger bound to this settler", eq(await messenger.settler(), await settler.getAddress()));
  add("settler uses this messenger", eq(await settler.messenger(), await messenger.getAddress()));
  add("selector for remote chain matches config", (await messenger.selectorOf(remote.chainId)).toString() === String(remote.selector),
      `${await messenger.selectorOf(remote.chainId)} vs ${remote.selector}`);
  add("remote messenger matches remote deployment", eq(await messenger.remoteMessenger(remote.chainId), remote.messenger));
  add("remote settler matches remote deployment", eq(await settler.remoteSettler(remote.chainId), remote.settler));
  add("messenger bootstrap locked (no admin left)", await messenger.locked(), "run wire.js with LOCK=1 when ready", "warn");
  add("settler bootstrap locked (no admin left)", await settler.locked(), "run wire.js with LOCK=1 when ready", "warn");
  try {
    const r = new ethers.Contract(router, ["function isChainSupported(uint64) view returns (bool)"], provider);
    add("router supports the destination selector", await r.isChainSupported(remote.selector));
  } catch (e) { add("router supports the destination selector", false, "isChainSupported call failed: " + e.shortMessage); }
  try {
    const fee = await settler.quoteFill(remote.chainId);
    add("fee quote works for this route", fee > 0n, `${ethers.formatEther(fee)} native`);
  } catch (e) { add("fee quote works for this route", false, e.shortMessage || e.message); }
  return out;
}
const report = (checks) => checks.map((c) => `${c.ok ? "PASS" : c.severity === "warn" ? "WARN" : "FAIL"}  ${c.name}${c.detail ? "  [" + c.detail + "]" : ""}`).join("\n");
const passed = (checks) => checks.every((c) => c.ok || c.severity === "warn");
module.exports = { preflight, report, passed };
