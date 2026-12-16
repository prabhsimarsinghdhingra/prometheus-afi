const { expect } = require("chai");
const { ethers } = require("hardhat");
const { increase, R } = require("./helpers");

describe("MultiSourceOracle", () => {
  let feeds, oracle;
  beforeEach(async () => {
    const F = await ethers.getContractFactory("MockRatioFeed");
    feeds = [await F.deploy(), await F.deploy(), await F.deploy()];
    oracle = await (await ethers.getContractFactory("MultiSourceOracle")).deploy(feeds.map((f) => f.target), 2, 3600, 1000);
  });
  it("returns the median", async () => {
    await feeds[0].set(R(1.0)); await feeds[1].set(R(0.98)); await feeds[2].set(R(1.02));
    const [ok, v] = await oracle.read();
    expect(ok).to.equal(true); expect(v).to.equal(R(1.0));
  });
  it("ignores stale sources but needs quorum", async () => {
    await increase(7200);
    await feeds[0].set(R(1)); // only one fresh
    expect((await oracle.read())[0]).to.equal(false);
    await feeds[1].set(R(1));
    expect((await oracle.read())[0]).to.equal(true);
  });
  it("flags excessive disagreement as invalid", async () => {
    await feeds[0].set(R(0.7)); await feeds[1].set(R(1.0)); await feeds[2].set(R(1.0));
    expect((await oracle.read())[0]).to.equal(false);
  });
  it("rejects duplicate feeds and bad config", async () => {
    const C = await ethers.getContractFactory("MultiSourceOracle");
    await expect(C.deploy([feeds[0].target, feeds[0].target], 1, 10, 10)).to.be.revertedWithCustomError(C, "BadConfig");
    await expect(C.deploy([feeds[0].target], 2, 10, 10)).to.be.revertedWithCustomError(C, "BadConfig");
  });
});
