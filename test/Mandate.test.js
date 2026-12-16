const { expect } = require("chai");
const { ethers } = require("hardhat");
const { increase, U, R, sortedOrder } = require("./helpers");

describe("MandateAccount (bounded agent autonomy)", () => {
  let owner, agent, other, acct, usdc, market, reg, oracle, feed, spec;
  beforeEach(async () => {
    [owner, agent, other] = await ethers.getSigners();
    acct = await (await ethers.getContractFactory("MandateAccount")).deploy(owner.address);
    usdc = await (await ethers.getContractFactory("MockERC20")).deploy("USDC", "USDC", 6);
    reg = await (await ethers.getContractFactory("PrismRegistry")).deploy();
    feed = await (await ethers.getContractFactory("MockRatioFeed")).deploy();
    oracle = await (await ethers.getContractFactory("MultiSourceOracle")).deploy([feed.target], 1, 86400 * 30, 10000);
    market = await (await ethers.getContractFactory("PrometheusMarket")).deploy(reg.target, other.address, 500);
    spec = ethers.id("m"); await reg.register(spec, "x");
    await usdc.mint(acct.target, U(100000));
    await market.createSeries({ asset: usdc.target, oracle: oracle.target, specHash: spec, sizes: [U(1000), 0, 0],
      threshold: R(0.95), floor: R(0.8), observation: 0, auctionDuration: 3600, coverageDuration: 86400 });
  });
  const selQuote = () => market.interface.getFunction("submitQuote").selector;

  it("agent can underwrite inside its mandate and nothing else", async () => {
    const exp = (await ethers.provider.getBlock("latest")).timestamp + 86400;
    await acct.setMandate(agent.address, exp, U(2000), U(3000));
    await acct.allowSpender(agent.address, market.target, true);
    await acct.allowCall(agent.address, market.target, selQuote(), true);
    await acct.connect(agent).approveToken(usdc.target, market.target, U(1000));
    const data = market.interface.encodeFunctionData("submitQuote", [1, 0, U(1000), 500]);
    await acct.connect(agent).execute(market.target, data);
    expect((await market.getQuote(1, 0, 0)).underwriter).to.equal(acct.target);
    // limits
    await expect(acct.connect(agent).approveToken(usdc.target, market.target, U(2001))).to.be.revertedWithCustomError(acct, "LimitExceeded");
    await acct.connect(agent).approveToken(usdc.target, market.target, U(2000));
    await expect(acct.connect(agent).approveToken(usdc.target, market.target, U(1500))).to.be.revertedWithCustomError(acct, "LimitExceeded"); // daily cap
    await expect(acct.connect(agent).approveToken(usdc.target, other.address, 1)).to.be.revertedWithCustomError(acct, "NotAuthorized");
    // cannot drain funds directly, ever
    const drain = usdc.interface.encodeFunctionData("transfer", [agent.address, U(1)]);
    await acct.allowCall(agent.address, usdc.target, drain.slice(0, 10), true); // even if owner mistakenly allows it
    await expect(acct.connect(agent).execute(usdc.target, drain)).to.be.revertedWithCustomError(acct, "NotAuthorized");
    // unlisted call
    await expect(acct.connect(agent).execute(market.target, market.interface.encodeFunctionData("poke", [1]))).to.be.revertedWithCustomError(acct, "NotAuthorized");
    // strangers get nothing
    await expect(acct.connect(other).execute(market.target, data)).to.be.revertedWithCustomError(acct, "NotAuthorized");
  });

  it("expiry, revocation and pause kill authority; only owner can configure", async () => {
    const exp = (await ethers.provider.getBlock("latest")).timestamp + 1000;
    await acct.setMandate(agent.address, exp, U(1), U(1));
    await acct.allowSpender(agent.address, market.target, true);
    await acct.connect(agent).approveToken(usdc.target, market.target, 1);
    await acct.setPaused(true);
    await expect(acct.connect(agent).approveToken(usdc.target, market.target, 1)).to.be.revertedWithCustomError(acct, "NotAuthorized");
    await acct.setPaused(false);
    await acct.revokeAgent(agent.address);
    await expect(acct.connect(agent).approveToken(usdc.target, market.target, 1)).to.be.revertedWithCustomError(acct, "NotAuthorized");
    await expect(acct.connect(agent).setMandate(agent.address, 9e9, 1e9, 1e9)).to.be.revertedWithCustomError(acct, "NotOwner");
    await acct.withdraw(usdc.target, owner.address, U(5));
    expect(await usdc.balanceOf(owner.address)).to.equal(U(5));
  });
});
