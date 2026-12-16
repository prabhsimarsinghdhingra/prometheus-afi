const { expect } = require("chai");
const { ethers } = require("hardhat");
const { increase, U, R, sortedOrder } = require("./helpers");

describe("PrometheusMarket", () => {
  let reg, usdc, f1, f2, f3, oracle, market, specHash;
  let owner, feeTo, u1, u2, u3, u4, u5, buyer, keeper;
  const DAY = 86400;

  async function setup() {
    [owner, feeTo, u1, u2, u3, u4, u5, buyer, keeper] = await ethers.getSigners();
    reg = await (await ethers.getContractFactory("PrismRegistry")).deploy();
    usdc = await (await ethers.getContractFactory("MockERC20")).deploy("USDC", "USDC", 6);
    const F = await ethers.getContractFactory("MockRatioFeed");
    f1 = await F.deploy(); f2 = await F.deploy(); f3 = await F.deploy();
    oracle = await (await ethers.getContractFactory("MultiSourceOracle")).deploy(
      [await f1.getAddress(), await f2.getAddress(), await f3.getAddress()], 2, 7 * DAY, 3000);
    market = await (await ethers.getContractFactory("PrometheusMarket")).deploy(await reg.getAddress(), feeTo.address, 1000);
    specHash = ethers.id("spec-lst-depeg-v1");
    await reg.register(specHash, "ipfs://spec");
    for (const s of [u1, u2, u3, u4, u5, buyer]) {
      await usdc.mint(s.address, U(1_000_000));
      await usdc.connect(s).approve(await market.getAddress(), ethers.MaxUint256);
    }
  }
  const params = () => ({
    asset: usdc.target, oracle: oracle.target, specHash, sizes: [U(10000), U(20000), U(70000)],
    threshold: R(0.95), floor: R(0.80), observation: 3600, auctionDuration: 3600, coverageDuration: 90 * DAY,
  });
  async function runAuction() {
    await market.createSeries(params());
    const id = await market.seriesCount();
    // junior: cheapest two fill 10k at marginal 2000
    await market.connect(u1).submitQuote(id, 0, U(6000), 2000);
    await market.connect(u2).submitQuote(id, 0, U(6000), 1500);
    await market.connect(u3).submitQuote(id, 0, U(6000), 3000);
    await market.connect(u3).submitQuote(id, 1, U(20000), 800);
    await market.connect(u4).submitQuote(id, 2, U(40000), 300);
    await market.connect(u5).submitQuote(id, 2, U(40000), 250);
    await increase(3601);
    await market.connect(keeper).finalize(id, await sortedOrder(market, id, 0), await sortedOrder(market, id, 1), await sortedOrder(market, id, 2));
    return id;
  }

  beforeEach(setup);

  it("registry is permissionless and rejects duplicates / unknown specs", async () => {
    await expect(reg.register(specHash, "x")).to.be.revertedWithCustomError(reg, "AlreadyRegistered");
    await expect(reg.attest(ethers.id("nope"), 1)).to.be.revertedWithCustomError(reg, "UnknownSpec");
    await reg.connect(u1).attest(specHash, 2);
    expect(await reg.attestations(specHash, u1.address)).to.equal(2);
    const p = params(); p.specHash = ethers.id("unregistered");
    await expect(market.createSeries(p)).to.be.revertedWithCustomError(market, "UnknownSpec");
  });

  it("rejects bad params and non-ready oracle", async () => {
    const p = params(); p.floor = p.threshold;
    await expect(market.createSeries(p)).to.be.revertedWithCustomError(market, "BadParams");
    await f1.set(R(0.9)); await f2.set(R(0.9)); await f3.set(R(0.9));
    await expect(market.createSeries(params())).to.be.revertedWithCustomError(market, "OracleNotReady");
  });

  it("clears a uniform-price auction cheapest-first and enforces honest ordering", async () => {
    await market.createSeries(params());
    const id = await market.seriesCount();
    await market.connect(u1).submitQuote(id, 0, U(6000), 2000);
    await market.connect(u2).submitQuote(id, 0, U(6000), 1500);
    await market.connect(u3).submitQuote(id, 0, U(6000), 3000);
    await market.connect(u3).submitQuote(id, 1, U(20000), 800);
    await market.connect(u4).submitQuote(id, 2, U(70000), 300);
    await expect(market.finalize(id, [], [], [])).to.be.revertedWithCustomError(market, "WrongState");
    await increase(3601);
    // censoring the cheapest quote (wrong order / incomplete) must fail
    await expect(market.finalize(id, [0, 2], [0], [0])).to.be.revertedWithCustomError(market, "BadOrdering");
    await expect(market.finalize(id, [0, 1, 2], [0], [0])).to.be.revertedWithCustomError(market, "BadOrdering"); // not sorted
    await market.finalize(id, [1, 0, 2], [0], [0]);
    const s = await market.getSeries(id);
    expect(s.state).to.equal(2); // Active
    expect(s.rates[0]).to.equal(2000n); expect(s.rates[1]).to.equal(800n); expect(s.rates[2]).to.equal(300n);
    expect((await market.getQuote(id, 0, 1)).filled).to.equal(U(6000));
    expect((await market.getQuote(id, 0, 0)).filled).to.equal(U(4000));
    expect((await market.getQuote(id, 0, 2)).filled).to.equal(0n);
  });

  it("cancels an under-filled auction and refunds everyone", async () => {
    await market.createSeries(params());
    const id = await market.seriesCount();
    await market.connect(u1).submitQuote(id, 0, U(5000), 2000); // junior only half filled
    await market.connect(u3).submitQuote(id, 1, U(20000), 800);
    await market.connect(u4).submitQuote(id, 2, U(70000), 300);
    await increase(3601);
    await market.finalize(id, [0], [0], [0]);
    expect((await market.getSeries(id)).state).to.equal(4);
    const before = await usdc.balanceOf(u1.address);
    await market.connect(u1).claimPosition(id, 0, 0);
    expect(await usdc.balanceOf(u1.address)).to.equal(before + U(5000));
    await expect(market.connect(u1).claimPosition(id, 0, 0)).to.be.revertedWithCustomError(market, "AlreadyClaimed");
    await expect(market.connect(u2).claimPosition(id, 0, 0)).to.be.revertedWithCustomError(market, "NotUnderwriter");
  });

  it("anyone can cancel a stale auction (liveness)", async () => {
    await market.createSeries(params());
    const id = await market.seriesCount();
    await market.connect(u1).submitQuote(id, 0, U(100), 1000);
    await increase(3601 + 7 * DAY);
    await market.connect(keeper).cancelStale(id);
    await market.connect(u1).claimPosition(id, 0, 0);
  });

  it("no-trigger path: premium flows to tranches by rate*size, collateral returned, fee accrued", async () => {
    const id = await runAuction();
    const prem = await market.quotePremium(id, U(100000));
    // W = 2000*10k + 800*20k + 300*70k = 57,000,000 (bps*USDC); annual = 100k*W/(100k*1e4)=5700 USDC; *90/365
    const expected = (U(5700) * BigInt(90 * DAY)) / BigInt(365 * DAY);
    expect(prem).to.be.closeTo(expected, 5n);
    await market.connect(buyer).buyProtection(id, U(100000), prem);
    await expect(market.connect(buyer).buyProtection(id, 1, prem)).to.be.revertedWithCustomError(market, "Exhausted");
    await increase(91 * DAY);
    await expect(market.poke(id)).to.be.revertedWithCustomError(market, "WrongState");
    await market.expire(id);
    // underwriters claim + redeem
    await market.connect(u1).claimPosition(id, 0, 0); await market.connect(u2).claimPosition(id, 0, 1);
    await market.connect(u3).claimPosition(id, 0, 2); await market.connect(u3).claimPosition(id, 1, 0);
    await market.connect(u4).claimPosition(id, 2, 0); await market.connect(u5).claimPosition(id, 2, 1);
    const bal = async (a) => usdc.balanceOf(a.address);
    const b2 = await bal(u2);
    const jr = await market.tokenId(id, 1);
    expect(await market.balanceOf(u2.address, jr)).to.equal(U(6000));
    await market.connect(u2).redeemTranche(id, 0, U(6000));
    expect((await bal(u2)) - b2).to.be.gt(U(6000)); // collateral + premium share
    await market.connect(u1).redeemTranche(id, 0, U(4000));
    await market.connect(u3).redeemTranche(id, 1, U(20000));
    await market.connect(u4).redeemTranche(id, 2, U(30000));
    await market.connect(u5).redeemTranche(id, 2, U(40000));
    await market.collectFees(usdc.target);
    expect(await usdc.balanceOf(market.target)).to.be.lt(10n);
  });

  it("senior quotes: cheaper fills first, refund for unfilled", async () => {
    const id = await runAuction();
    expect((await market.getQuote(id, 2, 1)).filled).to.equal(U(40000)); // u5 @250 first
    expect((await market.getQuote(id, 2, 0)).filled).to.equal(U(30000)); // u4 @300 partial
    const before = await usdc.balanceOf(u4.address);
    await market.connect(u4).claimPosition(id, 2, 0);
    expect((await usdc.balanceOf(u4.address)) - before).to.equal(U(10000));
    expect(await market.balanceOf(u4.address, await market.tokenId(id, 3))).to.equal(U(30000));
  });

  it("trigger path: sustained breach pays through the waterfall; solvency holds to the wei", async () => {
    const id = await runAuction();
    const cover = U(100000);
    const prem = await market.quotePremium(id, cover);
    await market.connect(buyer).buyProtection(id, cover, prem);
    await increase(10 * DAY);
    for (const f of [f1, f2, f3]) await f.set(R(1)); // keep feeds fresh (stale feeds are correctly rejected)
    // clean poke is a no-op
    await market.poke(id);
    // depeg: all feeds 0.90 -> severity = (0.95-0.90)/(0.95-0.80) = 1/3
    for (const f of [f1, f2, f3]) await f.set(R(0.9));
    await market.poke(id); // starts clock
    expect((await market.getSeries(id)).breachSince).to.be.gt(0);
    await increase(1800);
    await market.poke(id); // too early, still observing
    expect((await market.getSeries(id)).state).to.equal(2);
    // adverse selection guard: cannot buy during breach
    await expect(market.connect(buyer).buyProtection(id, 1, prem)).to.be.revertedWithCustomError(market, "BreachInProgress");
    await increase(1900);
    await market.poke(id); // triggers
    const s = await market.getSeries(id);
    expect(s.state).to.equal(3);
    const loss = (cover * s.severity) / 10n ** 18n;
    expect(s.payoutTotal).to.equal(loss);
    // waterfall: junior 10k lost, mezz 20k lost, senior loses the rest
    const seniorLoss = loss - U(30000);
    expect(s.redeemable[0]).to.be.lt(U(10000)); // junior collateral wiped, keeps only a premium share
    const net = (s.premiumPool * 9000n) / 10000n;
    const w = 2000n * U(10000) + 800n * U(20000) + 300n * U(70000);
    const seniorShare = (net * 300n * U(70000)) / w;
    expect(s.redeemable[2]).to.equal(U(70000) - seniorLoss + seniorShare);
    expect(s.redeemable[0] + s.redeemable[1] + s.redeemable[2] + loss).to.be.lte(U(100000) + net);

    // everyone settles
    await market.connect(buyer).claimPayout(id, cover);
    for (const [u, t, i] of [[u1, 0, 0], [u2, 0, 1], [u3, 0, 2], [u3, 1, 0], [u4, 2, 0], [u5, 2, 1]]) await market.connect(u).claimPosition(id, t, i);
    for (const [u, t] of [[u1, 0], [u2, 0], [u3, 1], [u4, 2], [u5, 2]]) {
      const tok = await market.tokenId(id, t + 1);
      const b = await market.balanceOf(u.address, tok);
      if (b > 0n) await market.connect(u).redeemTranche(id, t, b);
    }
    await market.collectFees(usdc.target);
    const left = await usdc.balanceOf(market.target);
    expect(left).to.be.lt(10n); // only rounding dust remains: no insolvency, nothing stuck
    expect(await usdc.balanceOf(feeTo.address)).to.equal((s.premiumPool * 1000n) / 10000n);
  });

  it("invalid oracle can neither start nor clear a breach; spread check enforced", async () => {
    const id = await runAuction();
    for (const f of [f1, f2, f3]) await f.set(R(0.9));
    await market.poke(id);
    await f1.set(R(0.5)); await f2.set(R(1.5)); await f3.set(R(1.0)); // wide disagreement -> invalid
    await expect(market.poke(id)).to.be.revertedWithCustomError(market, "OracleNotReady");
    expect((await market.getSeries(id)).breachSince).to.be.gt(0);
  });

  it("recovery before the observation window clears the breach (no payout)", async () => {
    const id = await runAuction();
    for (const f of [f1, f2, f3]) await f.set(R(0.9));
    await market.poke(id);
    await increase(1000);
    for (const f of [f1, f2, f3]) await f.set(R(0.99));
    await market.poke(id);
    expect((await market.getSeries(id)).breachSince).to.equal(0);
    expect((await market.getSeries(id)).state).to.equal(2);
  });

  it("cannot over-withdraw: tranche tokens and protection tokens are the only claims", async () => {
    const id = await runAuction();
    await market.connect(buyer).buyProtection(id, U(1000), U(1000));
    await increase(91 * DAY);
    await market.expire(id);
    await expect(market.connect(u1).claimPayout(id, 1)).to.be.reverted;
    await expect(market.connect(u1).redeemTranche(id, 0, 1)).to.be.reverted;
  });
});
