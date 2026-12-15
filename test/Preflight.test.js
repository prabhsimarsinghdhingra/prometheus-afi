const { expect } = require("chai");
const { ethers } = require("hardhat");
const { preflight, report, passed } = require("../scripts/lib/ccip_preflight");

describe("CCIP preflight checks (against the paired mock routers)", () => {
  const A = 1111, B = 2222;
  async function stack(wireRemoteCorrectly = true) {
    const [d, feeTo] = await ethers.getSigners();
    const R_ = await ethers.getContractFactory("MockCCIPRouter");
    const rA = await R_.deploy(111), rB = await R_.deploy(222); await rA.setPeer(rB.target); await rB.setPeer(rA.target);
    const M = await ethers.getContractFactory("CCIPMessenger"); const mA = await M.deploy(rA.target, 300000), mB = await M.deploy(rB.target, 300000);
    await mA.configure(B, 222, wireRemoteCorrectly ? mB.target : d.address); await mB.configure(A, 111, mA.target);
    const S = await ethers.getContractFactory("IntentSettler");
    const sA = await S.deploy(mA.target, feeTo.address, 30, 3600, A), sB = await S.deploy(mB.target, feeTo.address, 30, 3600, B);
    await mA.bindSettler(sA.target); await mB.bindSettler(sB.target); await sA.configureRemote(B, sB.target); await sB.configureRemote(A, sA.target);
    return { rA, mA, sA, mB, sB };
  }
  const run = (x, expectedRouter) => preflight({ provider: ethers.provider, ethers, messenger: x.mA, settler: x.sA, expectedRouter,
    remote: { chainId: B, selector: "222", messenger: x.mB.target, settler: x.sB.target } });
  it("passes a correct deployment (warns until locked)", async () => {
    const x = await stack(); const c = await run(x, x.rA.target);
    expect(passed(c)).to.equal(true); expect(c.filter((k) => k.severity === "warn").length).to.equal(2);
    await x.mA.lock(); await x.sA.lock();
    expect((await run(x, x.rA.target)).every((k) => k.ok)).to.equal(true);
  });
  it("fails on a wrong router or a mis-wired remote messenger", async () => {
    const x = await stack(false); const c = await run(x, x.rA.target);
    expect(passed(c)).to.equal(false); expect(report(c)).to.contain("FAIL  remote messenger matches remote deployment");
    const y = await stack(); expect(passed(await run(y, ethers.ZeroAddress))).to.equal(false);
  });
});
