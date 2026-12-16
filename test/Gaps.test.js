const { expect } = require("chai");
const { ethers } = require("hardhat");
const { v3Basic } = require("../scripts/lib/ccip_args");
const { increase, now, U, R, sortedOrder } = require("./helpers");

describe("NettingSettlement (on-chain multilateral netting)", () => {
  let net, tok, A, B, C, domain;
  const types = { Obligation: [
    { name: "payer", type: "address" }, { name: "payee", type: "address" }, { name: "token", type: "address" },
    { name: "amount", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint64" } ] };
  beforeEach(async () => {
    [A, B, C] = await ethers.getSigners();
    net = await (await ethers.getContractFactory("NettingSettlement")).deploy();
    tok = await (await ethers.getContractFactory("MockERC20")).deploy("T", "T", 6);
    domain = { name: "PrometheusNetting", version: "1", chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: net.target };
    for (const [s, amt] of [[A, 10], [B, 0], [C, 0]]) { await tok.mint(s.address, U(1000)); await tok.connect(s).approve(net.target, ethers.MaxUint256); if (amt) await net.connect(s).deposit(tok.target, U(amt)); }
  });
  const ob = async (s, to, amt, nonce, dl) => {
    const o = { payer: s.address, payee: to.address, token: tok.target, amount: U(amt), nonce, deadline: dl ?? (await now()) + 3600 };
    return [o, await s.signTypedData(domain, types, o)];
  };
  it("settles a 290 gross ring with only 10 of liquidity", async () => {
    const x = [await ob(A, B, 100, 0), await ob(B, C, 100, 0), await ob(C, A, 90, 0)];
    await expect(net.settle(x.map((r) => r[0]), x.map((r) => r[1]))).to.emit(net, "BatchSettled").withArgs(tok.target, 3, U(290), U(10));
    expect(await net.balance(tok.target, A.address)).to.equal(0n);
    expect(await net.balance(tok.target, B.address)).to.equal(0n);
    expect(await net.balance(tok.target, C.address)).to.equal(U(10));
    await net.connect(C).withdraw(tok.target, U(10));
    // replay and tampering fail
    await expect(net.settle(x.map((r) => r[0]), x.map((r) => r[1]))).to.be.revertedWithCustomError(net, "NonceUsed");
  });
  it("reverts atomically if a NET debtor is underfunded, rejects forged / expired / mixed batches", async () => {
    const big = [await ob(A, B, 500, 1)];
    await expect(net.settle([big[0][0]], [big[0][1]])).to.be.revertedWithCustomError(net, "InsufficientNet").withArgs(A.address);
    const forged = await ob(A, B, 1, 2); forged[0].amount = U(2);
    await expect(net.settle([forged[0]], [forged[1]])).to.be.revertedWithCustomError(net, "BadSignature");
    const old = await ob(A, B, 1, 3, (await now()) - 1);
    await expect(net.settle([old[0]], [old[1]])).to.be.revertedWithCustomError(net, "Expired");
    await expect(net.settle([], [])).to.be.revertedWithCustomError(net, "BadBatch");
    expect(await net.nonceUsed(A.address, 1)).to.equal(false); // failed batch consumed nothing
  });
});

describe("ExposureLimitPolicy (portfolio-level, on-chain)", () => {
  let owner, agent, u, acct, policy, market, reg, usdc, o1, o2, f, f2, keeperS;
  const DAY = 86400;
  beforeEach(async () => {
    [owner, agent, u, keeperS] = await ethers.getSigners();
    reg = await (await ethers.getContractFactory("PrismRegistry")).deploy();
    usdc = await (await ethers.getContractFactory("MockERC20")).deploy("U", "U", 6);
    const F = await ethers.getContractFactory("MockRatioFeed");
    f = await F.deploy(); f2 = await F.deploy();
    const O = await ethers.getContractFactory("MultiSourceOracle");
    o1 = await O.deploy([f.target], 1, 90 * DAY, 10000); o2 = await O.deploy([f2.target], 1, 90 * DAY, 10000);
    market = await (await ethers.getContractFactory("PrometheusMarket")).deploy(reg.target, u.address, 0);
    acct = await (await ethers.getContractFactory("MandateAccount")).deploy(owner.address);
    policy = await (await ethers.getContractFactory("ExposureLimitPolicy")).deploy(owner.address, acct.target, market.target);
    await usdc.mint(acct.target, U(100000));
    const spec = ethers.id("s"); await reg.register(spec, "x");
    for (const o of [o1, o1, o2, o2]) await market.createSeries({ asset: usdc.target, oracle: o.target, specHash: spec, sizes: [U(1000), 0, 0], threshold: R(0.95), floor: R(0.8), observation: 0, auctionDuration: 3600, coverageDuration: 86400 });
    const exp = (await now()) + 30 * DAY;
    await acct.setMandate(agent.address, exp, U(100000), U(100000));
    await acct.allowSpender(agent.address, market.target, true);
    await acct.allowCall(agent.address, market.target, market.interface.getFunction("submitQuote").selector, true);
    await acct.setPolicy(policy.target);
  });
  const quote = async (id, amt) => {
    await acct.connect(agent).approveToken(usdc.target, market.target, U(amt));
    return acct.connect(agent).execute(market.target, market.interface.encodeFunctionData("submitQuote", [id, 0, U(amt), 500]));
  };
  it("denies by default, then enforces total / per-asset / per-oracle (common-cause) caps and releases on resolution", async () => {
    await expect(quote(1, 100)).to.be.revertedWithCustomError(policy, "LimitExceeded").withArgs("total");
    await policy.setMaxTotal(U(2000)); await policy.setMaxPerAsset(usdc.target, U(2000));
    await policy.setMaxPerOracle(o1.target, U(1000)); await policy.setMaxPerOracle(o2.target, U(1000));
    await quote(1, 600);
    await expect(quote(2, 600)).to.be.revertedWithCustomError(policy, "LimitExceeded").withArgs("oracle"); // same oracle = same cause
    await quote(3, 600);                                                                                 // different oracle is fine
    await expect(quote(4, 600)).to.be.revertedWithCustomError(policy, "LimitExceeded").withArgs("oracle"); // o2 already at 600 of 1000
    await policy.setMaxTotal(U(1300));
    await expect(quote(4, 500)).to.be.revertedWithCustomError(policy, "LimitExceeded").withArgs("total");
    expect(await policy.total()).to.equal(U(1200));
    await expect(policy.release(0)).to.be.revertedWithCustomError(policy, "NotReleasable");
    await increase(3601 + 7 * DAY); await market.cancelStale(1);
    await policy.release(0);
    expect(await policy.total()).to.equal(U(600));
    await expect(policy.release(0)).to.be.revertedWithCustomError(policy, "NotReleasable");
  });
  it("only the account may call validate; owner-only setters", async () => {
    await expect(policy.validate(agent.address, market.target, "0x")).to.be.revertedWithCustomError(policy, "NotAccount");
    await expect(policy.connect(agent).setMaxTotal(1)).to.be.revertedWithCustomError(policy, "NotOwner");
  });
});

describe("CCIPMessenger real code path via paired mock routers", () => {
  const A = 1111, B = 2222;
  it("open -> fill -> automatic cross-router delivery -> settle (no manual relay)", async () => {
    const [d, user, solver, rcpt, feeTo, rando] = await ethers.getSigners();
    const R_ = await ethers.getContractFactory("MockCCIPRouter");
    const rA = await R_.deploy(111), rB = await R_.deploy(222);
    await rA.setPeer(rB.target); await rB.setPeer(rA.target);
    const M = await ethers.getContractFactory("CCIPMessenger");
    const mA = await M.deploy(rA.target, v3Basic(300000)), mB = await M.deploy(rB.target, v3Basic(300000));
    await mA.configure(B, 222, mB.target); await mB.configure(A, 111, mA.target);
    const S = await ethers.getContractFactory("IntentSettler");
    const sA = await S.deploy(mA.target, feeTo.address, 30, 3600, A), sB = await S.deploy(mB.target, feeTo.address, 30, 3600, B);
    await mA.bindSettler(sA.target); await mB.bindSettler(sB.target);
    await sA.configureRemote(B, sB.target); await sB.configureRemote(A, sA.target);
    for (const x of [sA, sB, mA, mB]) await x.lock();
    const T = await ethers.getContractFactory("MockERC20");
    const tA = await T.deploy("A", "A", 6), tB = await T.deploy("B", "B", 6);
    await tA.mint(user.address, U(1000)); await tB.mint(solver.address, U(1000));
    await tA.connect(user).approve(sA.target, U(1000)); await tB.connect(solver).approve(sB.target, U(1000));
    const enc = ethers.AbiCoder.defaultAbiCoder().encode(["tuple(address,uint256,address,uint256,address,uint256)"], [[tA.target, U(1000), tB.target, U(995), rcpt.address, B]]);
    const tx = await sA.connect(user).open({ fillDeadline: (await now()) + 3600, orderDataType: await sA.TRANSFER_INTENT_TYPE(), orderData: enc });
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return sA.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "Open");
    const fee = await sB.quoteFill(A);
    expect(fee).to.equal(await rB.fee());
    await sB.connect(solver).fill(ev.args[0], ev.args[1].fillInstructions[0].originData, ethers.AbiCoder.defaultAbiCoder().encode(["address"], [solver.address]), { value: fee });
    expect(await tB.balanceOf(rcpt.address)).to.equal(U(995));
    expect(await tA.balanceOf(solver.address)).to.equal(U(1000) - (U(1000) * 30n) / 10000n); // settled automatically
    // authentication
    await expect(mA.connect(rando).ccipReceive({ messageId: ethers.ZeroHash, sourceChainSelector: 222, sender: "0x", data: "0x", destTokenAmounts: [] })).to.be.revertedWithCustomError(mA, "NotRouter");
    await expect(mA.connect(rando).send(B, sB.target, "0x", rando.address)).to.be.revertedWithCustomError(mA, "NotSettler");
    expect(await rB.lastExtraArgs()).to.equal(v3Basic(300000)); // the lane received the V3 format
    await expect(M.deploy(rA.target, "0xdeadbeef").then(async (m) => { await m.configure(B, 222, mB.target); await m.bindSettler(sA.target); return m.quote(B, "0x"); })).to.be.revertedWithCustomError(rA, "InvalidExtraArgsTag");
    await expect(mA.setExtraArgs("0x181dcf10")).to.be.revertedWithCustomError(mA, "IsLocked"); // frozen once locked
    await expect(mA.connect(rando).setExtraArgs("0x")).to.be.revertedWithCustomError(mA, "NotDeployer");
  });
});
