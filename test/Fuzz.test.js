const { expect } = require("chai");
const { ethers } = require("hardhat");
const { increase, U, R, sortedOrder } = require("./helpers");

// seeded PRNG so failures are reproducible
const prng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

describe("Randomised solvency / conservation (PrometheusMarket)", function () {
  this.timeout(300000);
  it("holds across 40 random series: nothing created, nothing trapped, waterfall ordered", async () => {
    const rnd = prng(20261214), ri = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
    const [owner, feeTo, buyer, keeper, ...uw] = await ethers.getSigners();
    const reg = await (await ethers.getContractFactory("PrismRegistry")).deploy();
    const usdc = await (await ethers.getContractFactory("MockERC20")).deploy("U", "U", 6);
    const F = await ethers.getContractFactory("MockRatioFeed");
    const feeds = [await F.deploy(), await F.deploy(), await F.deploy()];
    const oracle = await (await ethers.getContractFactory("MultiSourceOracle")).deploy(feeds.map((f) => f.target), 2, 3 * 86400, 10000);
    const market = await (await ethers.getContractFactory("PrometheusMarket")).deploy(reg.target, feeTo.address, 1000);
    const spec = ethers.id("fuzz"); await reg.register(spec, "x");
    const actors = [buyer, ...uw.slice(0, 6)];
    for (const a of actors) { await usdc.mint(a.address, U(10_000_000)); await usdc.connect(a).approve(market.target, ethers.MaxUint256); }
    const sum = async () => { let t = await usdc.balanceOf(market.target); for (const a of actors) t += await usdc.balanceOf(a.address); return t; };
    const total0 = await sum();
    let triggered = 0;
    for (let it = 0; it < 40; it++) {
      for (const f of feeds) await f.set(R(1));
      const sizes = [U(ri(1, 50) * 100), U(ri(1, 100) * 100), U(ri(1, 200) * 100)];
      const max = sizes[0] + sizes[1] + sizes[2];
      await market.createSeries({ asset: usdc.target, oracle: oracle.target, specHash: spec, sizes, threshold: R(0.95), floor: R(0.8), observation: ri(0, 1800), auctionDuration: 3600, coverageDuration: 20 * 86400 });
      const id = await market.seriesCount();
      const quotes = [];
      for (let t = 0; t < 3; t++) {
        const n = ri(1, 4);
        for (let k = 0; k < n; k++) { const u = uw[ri(0, 5)]; const cap = (sizes[t] * BigInt(ri(10, 100))) / 100n; const rate = ri(0, 3000);
          await market.connect(u).submitQuote(id, t, cap, rate); quotes.push([u, t, quotes.filter((q) => q[1] === t).length]); }
        const u = uw[ri(0, 5)]; await market.connect(u).submitQuote(id, t, sizes[t], ri(0, 3000)); quotes.push([u, t, n]); // guarantees fill
      }
      await increase(3601);
      await market.connect(keeper).finalize(id, await sortedOrder(market, id, 0), await sortedOrder(market, id, 1), await sortedOrder(market, id, 2));
      expect((await market.getSeries(id)).state).to.equal(2);
      const cover = (max * BigInt(ri(10, 100))) / 100n;
      const prem = await market.quotePremium(id, cover);
      await market.connect(buyer).buyProtection(id, cover, prem);
      let sev = 0n;
      if (rnd() < 0.6) {
        const ratio = 0.5 + rnd() * 0.449; // below threshold
        for (const f of feeds) await f.set(R(ratio.toFixed(6)));
        await market.poke(id); await increase(1801);
        for (const f of feeds) await f.set(R(ratio.toFixed(6)));
        await market.poke(id);
        triggered++;
      } else { await increase(21 * 86400); await market.expire(id); }
      const s = await market.getSeries(id);
      expect(s.state).to.equal(3);
      sev = s.severity;
      expect(s.payoutTotal).to.equal((cover * sev) / 10n ** 18n);
      expect(s.payoutTotal).to.be.lte(cover);
      // waterfall ordering: a more senior tranche never loses while a more junior one is intact
      const lossOf = (t) => sizes[t] - (s.redeemable[t] - 0n); // upper bound; premium share only adds
      if (s.payoutTotal < sizes[0]) expect(s.redeemable[2]).to.be.gte(sizes[2]);
      await market.connect(buyer).claimPayout(id, cover);
      for (const [u, t, idx] of quotes) await market.connect(u).claimPosition(id, t, idx);
      for (const u of uw.slice(0, 6)) for (let t = 0; t < 3; t++) {
        const b = await market.balanceOf(u.address, await market.tokenId(id, t + 1));
        if (b > 0n) await market.connect(u).redeemTranche(id, t, b);
      }
    }
    await market.collectFees(usdc.target);
    expect((await sum()) + (await usdc.balanceOf(feeTo.address))).to.equal(total0); // exact conservation incl. protocol fees
    const dust = await usdc.balanceOf(market.target);
    expect(dust).to.be.lt(400n); // only rounding dust after 40 series
    expect(triggered).to.be.gt(5);
  });
});
