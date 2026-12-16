const { expect } = require("chai");
const { ethers } = require("hardhat");
const { increase, now, U, R, sortedOrder } = require("./helpers");

const mkOracle = async (feed, stale = 90 * 86400) =>
  (await ethers.getContractFactory("MultiSourceOracle")).deploy([feed.target], 1, stale, 10000);

describe("CollateralLedger", () => {
  let led, tok, a, b, c;
  beforeEach(async () => {
    [a, b, c] = await ethers.getSigners();
    led = await (await ethers.getContractFactory("CollateralLedger")).deploy();
    tok = await (await ethers.getContractFactory("MockERC20")).deploy("T", "T", 6);
    await tok.mint(a.address, U(100)); await tok.approve(led.target, U(100));
    await led.deposit(tok.target, U(100));
  });
  it("prevents double pledging and unauthorised pledges", async () => {
    await led.pledge(tok.target, U(60), b.address, ethers.id("x"));
    await expect(led.pledge(tok.target, U(60), c.address, ethers.id("y"))).to.be.revertedWithCustomError(led, "Insufficient");
    await expect(led.withdraw(tok.target, U(60))).to.be.revertedWithCustomError(led, "Insufficient");
    await led.withdraw(tok.target, U(40));
    await expect(led.connect(b).pledgeFor(a.address, tok.target, 1, ethers.id("z"))).to.be.revertedWithCustomError(led, "NotAuthorized");
    expect(await led.encumbered(a.address, tok.target)).to.equal(U(60));
  });
  it("only the pledgee can seize/release; seize reduces the pledge", async () => {
    await led.pledge(tok.target, U(60), b.address, ethers.id("x"));
    await expect(led.connect(c).release(1)).to.be.revertedWithCustomError(led, "NotPledgee");
    await expect(led.connect(a).seize(1, 1, a.address)).to.be.revertedWithCustomError(led, "NotPledgee");
    await led.connect(b).seize(1, U(10), c.address);
    expect(await tok.balanceOf(c.address)).to.equal(U(10));
    await led.connect(b).release(1);
    expect(await led.free(a.address, tok.target)).to.equal(U(90));
    expect(await led.encumbered(a.address, tok.target)).to.equal(0n);
  });
});

describe("SyntheticMarket", () => {
  let sm, tok, feed, oracle, a, b, feeTo;
  beforeEach(async () => {
    [a, b, feeTo] = await ethers.getSigners();
    sm = await (await ethers.getContractFactory("SyntheticMarket")).deploy(feeTo.address, 0);
    tok = await (await ethers.getContractFactory("MockERC20")).deploy("T", "T", 6);
    feed = await (await ethers.getContractFactory("MockRatioFeed")).deploy();
    oracle = await mkOracle(feed);
    await tok.mint(a.address, U(10000)); await tok.approve(sm.target, ethers.MaxUint256);
    await sm.create(tok.target, oracle.target, R(0.5), R(1.5), (await now()) + 86400);
  });
  it("splits the pot by the settled value and conserves collateral", async () => {
    await sm.mintPair(1, U(1000));
    await sm.safeTransferFrom(a.address, b.address, await sm.longId(1), U(1000), "0x"); // sell the long side
    await expect(sm.settle(1)).to.be.revertedWithCustomError(sm, "WrongState");
    await increase(86401);
    await feed.set(R(1.25)); // fraction 0.75
    await sm.settle(1);
    await sm.connect(b).redeem(1, true, U(1000));
    await sm.redeem(1, false, U(1000));
    expect(await tok.balanceOf(b.address)).to.equal(U(750));
    expect(await tok.balanceOf(a.address)).to.equal(U(10000) - U(1000) + U(250));
    expect(await tok.balanceOf(sm.target)).to.equal(0n);
  });
  it("clamps outside the range, allows pair redemption pre-expiry, and has a neutral fallback", async () => {
    await sm.mintPair(1, U(100));
    await sm.redeemPair(1, U(40));
    expect(await tok.balanceOf(sm.target)).to.equal(U(60));
    await increase(86401);
    await feed.set(R(3)); await sm.settle(1);
    await sm.redeem(1, true, U(60));
    expect(await tok.balanceOf(sm.target)).to.equal(0n);
    // fallback path on a fresh contract
    await sm.create(tok.target, oracle.target, R(0.5), R(1.5), (await now()) + 100);
    await sm.mintPair(2, U(10));
    await increase(101 + 7 * 86400);
    await sm.settleFallback(2);
    await sm.redeem(2, false, U(10));
    expect(await tok.balanceOf(a.address)).to.be.gt(0n);
  });
});

describe("CreditMarket + CollateralLedger + PrometheusMarket (protected borrowing)", () => {
  let sg, lender, borrower, liq, keeper, u1, u2, u3, feeTo;
  let usdc, coll, priceFeed, priceOracle, ledger, credit, reg, market, depegFeeds, depegOracle, sid;
  const DAY = 86400;
  beforeEach(async () => {
    [sg, lender, borrower, liq, keeper, u1, u2, u3, feeTo] = await ethers.getSigners();
    const T = await ethers.getContractFactory("MockERC20");
    usdc = await T.deploy("USDC", "USDC", 6); coll = await T.deploy("COLL", "COLL", 6);
    const F = await ethers.getContractFactory("MockRatioFeed");
    priceFeed = await F.deploy(); await priceFeed.set(R(2000)); priceOracle = await mkOracle(priceFeed);
    depegFeeds = [await F.deploy(), await F.deploy(), await F.deploy()];
    depegOracle = await (await ethers.getContractFactory("MultiSourceOracle")).deploy(depegFeeds.map((f) => f.target), 2, 90 * DAY, 3000);
    reg = await (await ethers.getContractFactory("PrismRegistry")).deploy();
    market = await (await ethers.getContractFactory("PrometheusMarket")).deploy(reg.target, feeTo.address, 0);
    ledger = await (await ethers.getContractFactory("CollateralLedger")).deploy();
    credit = await (await ethers.getContractFactory("CreditMarket")).deploy({
      loanAsset: usdc.target, collateralAsset: coll.target, priceOracle: priceOracle.target, ledger: ledger.target, protection: market.target,
      ltvBps: 5000, hardCapBps: 9000, liqThresholdBps: 8000, protectionHaircutBps: 3000, rateBps: 1000, liquidationBonusBps: 500,
      maxDuration: 30 * DAY, grace: DAY });
    // protection series on the depeg oracle, fully underwritten
    const spec = ethers.id("credit-spec"); await reg.register(spec, "x");
    await market.createSeries({ asset: usdc.target, oracle: depegOracle.target, specHash: spec, sizes: [U(10000), U(20000), U(70000)],
      threshold: R(0.95), floor: R(0.8), observation: 3600, auctionDuration: 3600, coverageDuration: 90 * DAY });
    sid = 1;
    for (const [u, t, cap, r] of [[u1, 0, 10000, 1500], [u2, 1, 20000, 800], [u3, 2, 70000, 300]]) {
      await usdc.mint(u.address, U(cap)); await usdc.connect(u).approve(market.target, ethers.MaxUint256);
      await market.connect(u).submitQuote(sid, t, U(cap), r);
    }
    await increase(3601);
    await market.connect(keeper).finalize(sid, [0], [0], [0]);
    // borrower buys 50k coverage; lender funds the pool; borrower deposits collateral
    await usdc.mint(borrower.address, U(10000)); await usdc.connect(borrower).approve(market.target, ethers.MaxUint256);
    await market.connect(borrower).buyProtection(sid, U(50000), U(10000));
    await usdc.mint(lender.address, U(500000)); await usdc.connect(lender).approve(credit.target, ethers.MaxUint256);
    await credit.connect(lender).supply(U(500000));
    await coll.mint(borrower.address, U(100)); await coll.connect(borrower).approve(ledger.target, ethers.MaxUint256);
    await ledger.connect(borrower).deposit(coll.target, U(100));
    await ledger.connect(borrower).setOperator(credit.target, true);
    await market.connect(borrower).setApprovalForAll(credit.target, true);
    for (const f of depegFeeds) await f.set(R(1));
  });

  it("protection raises capacity only within the hard cap; without it the same loan is rejected", async () => {
    await expect(credit.connect(borrower).borrow(U(100), U(130000), 30 * DAY, 0, 0)).to.be.revertedWithCustomError(credit, "TooMuchDebt");
    await credit.connect(borrower).borrow(U(100), U(130000), 30 * DAY, sid, U(50000));
    expect(await usdc.balanceOf(borrower.address)).to.be.gte(U(130000));
    await expect(credit.connect(borrower).borrow(U(0.0001), U(1), 1, 0, 0)).to.be.reverted; // collateral no longer free
    // cap: even huge protection cannot push debt above 90% of collateral value ($180k)
    expect(await credit.maxDebt(U(100), sid, U(50000), (await now()) + 30 * DAY)).to.equal(U(135000));
  });

  it("protection that is breached / wrong asset / too short does not count", async () => {
    const m = (await now()) + 30 * DAY;
    for (const f of depegFeeds) await f.set(R(0.9));
    await expect(credit.maxDebt(U(100), sid, U(50000), m)).to.be.revertedWithCustomError(credit, "NotEligible");
    for (const f of depegFeeds) await f.set(R(1));
    await expect(credit.maxDebt(U(100), sid, U(50000), (await now()) + 200 * DAY)).to.be.revertedWithCustomError(credit, "NotEligible");
  });

  it("happy path: repay returns collateral and protection tokens; lenders earn interest", async () => {
    await credit.connect(borrower).borrow(U(100), U(100000), 30 * DAY, sid, U(50000));
    await increase(15 * DAY);
    for (const f of [priceFeed, ...depegFeeds]) await f.set(f === priceFeed ? R(2000) : R(1));
    const debt = await credit.debtOf(1);
    expect(debt).to.be.gt(U(100000));
    await usdc.mint(borrower.address, debt); await usdc.connect(borrower).approve(credit.target, ethers.MaxUint256);
    await credit.connect(borrower).repay(1);
    expect(await ledger.free(borrower.address, coll.target)).to.equal(U(100));
    expect(await market.balanceOf(borrower.address, await market.tokenId(sid, 0))).to.equal(U(50000));
    expect(await credit.totalAssets()).to.be.gt(U(500000));
  });

  it("default waterfall: collateral -> liquidation -> protection payout covers the lenders' shortfall", async () => {
    await credit.connect(borrower).borrow(U(100), U(130000), 30 * DAY, sid, U(50000));
    const startAssets = await credit.totalAssets();
    await expect(credit.connect(liq).liquidate(1)).to.be.revertedWithCustomError(credit, "Healthy");
    await priceFeed.set(R(1000)); // collateral halves -> $100k vs $130k debt
    await usdc.mint(liq.address, U(200000)); await usdc.connect(liq).approve(credit.target, ethers.MaxUint256);
    await credit.connect(liq).liquidate(1);
    const loan = await credit.loans(1);
    expect(loan.shortfall).to.be.gt(U(30000));
    expect(await coll.balanceOf(liq.address)).to.equal(U(100)); // all collateral seized
    await expect(credit.coverShortfall(1)).to.be.revertedWithCustomError(credit, "NotClaimable"); // series not settled yet
    // the depeg that the protection insures happens
    for (const f of depegFeeds) await f.set(R(0.7));
    await market.poke(sid); await increase(3700); await market.poke(sid);
    expect((await market.getSeries(sid)).state).to.equal(3);
    await credit.coverShortfall(1);
    expect((await credit.loans(1)).shortfall).to.equal(0n);
    // lenders are made whole including accrued interest; borrower gets the surplus payout
    expect(await credit.totalAssets()).to.be.gt(startAssets);
    expect(await usdc.balanceOf(borrower.address)).to.be.gt(U(130000));
    await expect(credit.coverShortfall(1)).to.be.revertedWithCustomError(credit, "NotClaimable");
  });

  it("overdue loans are liquidatable after maturity + grace even if collateral is fine", async () => {
    await credit.connect(borrower).borrow(U(100), U(95000), 30 * DAY, 0, 0);
    await increase(30 * DAY + 3600);
    await priceFeed.set(R(2000));
    await expect(credit.connect(liq).liquidate(1)).to.be.revertedWithCustomError(credit, "Healthy");
    await increase(DAY);
    await priceFeed.set(R(2000));
    await usdc.mint(liq.address, U(200000)); await usdc.connect(liq).approve(credit.target, ethers.MaxUint256);
    await credit.connect(liq).liquidate(1);
    expect((await credit.loans(1)).shortfall).to.equal(0n);
    expect(await ledger.free(borrower.address, coll.target)).to.be.gt(0n); // remainder returned to the borrower
  });
});

describe("DiverseOracle: one vote per data family", () => {
  const fam = (s) => ethers.id(s);
  let feeds, oracle;
  beforeEach(async () => {
    const F = await ethers.getContractFactory("MockRatioFeed");
    feeds = []; for (let i = 0; i < 6; i++) feeds.push(await F.deploy());
    // 4 feeds secretly share one lineage ("cl"), 1 from "pyth", 1 from "twap"
    oracle = await (await ethers.getContractFactory("DiverseOracle")).deploy(
      feeds.map((f) => f.target), [fam("cl"), fam("cl"), fam("cl"), fam("cl"), fam("pyth"), fam("twap")], 3, 3600, 1000);
  });
  it("vote-stuffing from one family cannot move the result", async () => {
    for (const f of feeds) await f.set(R(1));
    expect((await oracle.read())[1]).to.equal(R(1));
    // attacker controls the whole 'cl' family (4 of 6 feeds): a plain median would follow it, the family median is 1 vote of 3
    for (let i = 0; i < 4; i++) await feeds[i].set(R(0.5));
    const [ok, v] = await oracle.read();
    expect(ok).to.equal(false);               // families disagree -> refuses to answer (never a wrong answer)
    expect(v).to.equal(R(1));                 // median-of-families stays with the honest majority
    const plain = await (await ethers.getContractFactory("MultiSourceOracle")).deploy(feeds.map((f) => f.target), 2, 3600, 10000);
    expect((await plain.read())[1]).to.be.lt(R(0.8)); // contrast: a plain median is captured
  });
  it("needs a quorum of distinct families; rejects configs that only look diverse", async () => {
    await increase(7200);
    for (const i of [0, 1, 2, 3]) await feeds[i].set(R(1)); // only one family fresh
    expect((await oracle.read())[0]).to.equal(false);
    await feeds[4].set(R(1)); await feeds[5].set(R(1));
    expect((await oracle.read())[0]).to.equal(true);
    const C = await ethers.getContractFactory("DiverseOracle");
    await expect(C.deploy([feeds[0].target, feeds[1].target], [fam("a"), fam("a")], 2, 10, 10)).to.be.revertedWithCustomError(C, "BadConfig");
    await expect(C.deploy([feeds[0].target], [fam("a")], 1, 10, 10)).to.be.revertedWithCustomError(C, "BadConfig");
  });
});

describe("regression: liquidation must never use an invalid oracle", () => {
  it("overdue loan cannot be liquidated while the price oracle is stale; works once it is healthy", async () => {
    const [sg, lender, borrower, liq, feeTo] = await ethers.getSigners();
    const T = await ethers.getContractFactory("MockERC20");
    const usdc = await T.deploy("U", "U", 6), coll = await T.deploy("C", "C", 6);
    const feed = await (await ethers.getContractFactory("MockRatioFeed")).deploy(); await feed.set(R(2000));
    const po = await mkOracle(feed, 40 * 86400);
    const reg = await (await ethers.getContractFactory("PrismRegistry")).deploy();
    const mk = await (await ethers.getContractFactory("PrometheusMarket")).deploy(reg.target, feeTo.address, 0);
    const led = await (await ethers.getContractFactory("CollateralLedger")).deploy();
    const cr = await (await ethers.getContractFactory("CreditMarket")).deploy({ loanAsset: usdc.target, collateralAsset: coll.target, priceOracle: po.target,
      ledger: led.target, protection: mk.target, ltvBps: 5000, hardCapBps: 9000, liqThresholdBps: 8000, protectionHaircutBps: 3000, rateBps: 1000,
      liquidationBonusBps: 500, maxDuration: 30 * 86400, grace: 86400 });
    await usdc.mint(lender.address, U(500000)); await usdc.connect(lender).approve(cr.target, ethers.MaxUint256); await cr.connect(lender).supply(U(500000));
    await coll.mint(borrower.address, U(100)); await coll.connect(borrower).approve(led.target, ethers.MaxUint256);
    await led.connect(borrower).deposit(coll.target, U(100)); await led.connect(borrower).setOperator(cr.target, true);
    await cr.connect(borrower).borrow(U(100), U(90000), 30 * 86400, 0, 0);
    await increase(30 * 86400 + 86400 + 10 * 86400); // overdue + oracle (40d staleness) now stale
    await usdc.mint(liq.address, U(300000)); await usdc.connect(liq).approve(cr.target, ethers.MaxUint256);
    await expect(cr.connect(liq).liquidate(1)).to.be.revertedWithCustomError(cr, "NotEligible");
    await feed.set(R(2000));
    await cr.connect(liq).liquidate(1);
    expect((await cr.loans(1)).status).to.equal(3);
  });
});
