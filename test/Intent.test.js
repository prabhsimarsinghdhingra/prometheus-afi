const { expect } = require("chai");
const { ethers } = require("hardhat");
const { increase, now, U } = require("./helpers");

describe("IntentSettler cross-chain flow (two logical chains)", () => {
  const A = 1111, B = 2222; // logical chain ids (override only used for tests)
  let owner, user, solver, recipient, feeTo, tokA, tokB, mA, mB, sA, sB;
  beforeEach(async () => {
    [owner, user, solver, recipient, feeTo] = await ethers.getSigners();
    const T = await ethers.getContractFactory("MockERC20");
    tokA = await T.deploy("USDC-A", "USDC", 6); tokB = await T.deploy("USDC-B", "USDC", 6);
    const M = await ethers.getContractFactory("MockMessenger");
    mA = await M.deploy(); mB = await M.deploy();
    const S = await ethers.getContractFactory("IntentSettler");
    sA = await S.deploy(mA.target, feeTo.address, 30, 3600, A);
    sB = await S.deploy(mB.target, feeTo.address, 30, 3600, B);
    await mA.bindSettler(sA.target); await mB.bindSettler(sB.target);
    await sA.configureRemote(B, sB.target); await sB.configureRemote(A, sA.target);
    await sA.lock(); await sB.lock();
    await tokA.mint(user.address, U(1000)); await tokB.mint(solver.address, U(5000));
    await tokA.connect(user).approve(sA.target, ethers.MaxUint256);
    await tokB.connect(solver).approve(sB.target, ethers.MaxUint256);
  });
  const intent = () => ({ inputToken: tokA.target, inputAmount: U(1000), outputToken: tokB.target, outputAmount: U(995), recipient: recipient.address, destinationChainId: B });
  const enc = (ti) => ethers.AbiCoder.defaultAbiCoder().encode(["tuple(address,uint256,address,uint256,address,uint256)"], [[ti.inputToken, ti.inputAmount, ti.outputToken, ti.outputAmount, ti.recipient, ti.destinationChainId]]);

  async function openOnchain() {
    const dl = (await now()) + 3600;
    const type = await sA.TRANSFER_INTENT_TYPE();
    const tx = await sA.connect(user).open({ fillDeadline: dl, orderDataType: type, orderData: enc(intent()) });
    const rc = await tx.wait();
    const ev = rc.logs.map((l) => { try { return sA.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "Open");
    return { orderId: ev.args[0], resolved: ev.args[1], dl };
  }

  it("open -> fill -> message -> settle moves value across chains with no bridge custody", async () => {
    const { orderId, resolved } = await openOnchain();
    expect(await tokA.balanceOf(sA.target)).to.equal(U(1000));
    const originData = resolved.fillInstructions[0].originData;
    const fee = await sB.quoteFill(A);
    const filler = ethers.AbiCoder.defaultAbiCoder().encode(["address"], [solver.address]);
    await sB.connect(solver).fill(orderId, originData, filler, { value: fee });
    expect(await tokB.balanceOf(recipient.address)).to.equal(U(995));
    await expect(sB.connect(solver).fill(orderId, originData, filler, { value: fee })).to.be.revertedWithCustomError(sB, "AlreadyFilled");
    // relayer delivers B -> A message
    const evs = await mB.queryFilter(mB.filters.MessageSent());
    expect(evs.length).to.equal(1);
    const e = evs[0].args;
    await mA.deliver(B, e.srcSettler, e.dstSettler, e.payload);
    const fee30 = (U(1000) * 30n) / 10000n;
    expect(await tokA.balanceOf(solver.address)).to.equal(U(1000) - fee30);
    await sA.collectFees(tokA.target);
    expect(await tokA.balanceOf(feeTo.address)).to.equal(fee30);
    // replay is impossible
    await expect(mA.deliver(B, e.srcSettler, e.dstSettler, e.payload)).to.be.revertedWithCustomError(sA, "BadOrder");
  });

  it("gasless: user signs EIP-712, any solver submits (no user registration, no user gas)", async () => {
    const type = await sA.TRANSFER_INTENT_TYPE();
    const dl = (await now()) + 3600;
    const order = { originSettler: sA.target, user: user.address, nonce: 0, originChainId: A, openDeadline: dl, fillDeadline: dl, orderDataType: type, orderData: enc(intent()) };
    const domain = { name: "PrometheusIntentSettler", version: "1", chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: sA.target };
    const types = { GaslessOrder: [
      { name: "originSettler", type: "address" }, { name: "user", type: "address" }, { name: "nonce", type: "uint256" },
      { name: "originChainId", type: "uint256" }, { name: "openDeadline", type: "uint32" }, { name: "fillDeadline", type: "uint32" },
      { name: "orderDataType", type: "bytes32" }, { name: "orderDataHash", type: "bytes32" } ] };
    const value = { ...order, orderDataHash: ethers.keccak256(order.orderData) };
    delete value.orderData;
    const sig = await user.signTypedData(domain, types, value);
    await expect(sA.connect(solver).openFor({ ...order, nonce: 5 }, sig, "0x")).to.be.revertedWithCustomError(sA, "BadOrder");
    const bad = await solver.signTypedData(domain, types, value);
    await expect(sA.connect(solver).openFor(order, bad, "0x")).to.be.revertedWithCustomError(sA, "BadSignature");
    await sA.connect(solver).openFor(order, sig, "0x");
    expect(await tokA.balanceOf(sA.target)).to.equal(U(1000));
    await expect(sA.connect(solver).openFor(order, sig, "0x")).to.be.revertedWithCustomError(sA, "BadOrder"); // nonce consumed
  });

  it("unfilled orders refund the user only after deadline + grace", async () => {
    const { orderId } = await openOnchain();
    await expect(sA.refund(orderId)).to.be.revertedWithCustomError(sA, "NotRefundable");
    await increase(3600 + 3600 + 5);
    await sA.refund(orderId);
    expect(await tokA.balanceOf(user.address)).to.equal(U(1000));
    await expect(sA.refund(orderId)).to.be.revertedWithCustomError(sA, "NotRefundable");
  });

  it("rejects forged messages, untrusted origins, tampered origin data and expired fills", async () => {
    const { orderId, resolved } = await openOnchain();
    const payload = ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "address"], [orderId, solver.address]);
    await expect(sA.connect(solver).onMessage(B, sB.target, payload)).to.be.revertedWithCustomError(sA, "NotMessenger");
    await expect(mA.deliver(B, solver.address, sA.target, payload)).to.be.revertedWithCustomError(sA, "UntrustedRemote");
    await expect(mA.deliver(9999, sB.target, sA.target, payload)).to.be.revertedWithCustomError(sA, "UntrustedRemote");
    const od = resolved.fillInstructions[0].originData;
    const filler = ethers.AbiCoder.defaultAbiCoder().encode(["address"], [solver.address]);
    await expect(sB.connect(solver).fill(ethers.id("x"), od, filler, { value: 1e15 })).to.be.revertedWithCustomError(sB, "BadOrder");
    await expect(sA.connect(solver).fill(orderId, od, filler, { value: 1e15 })).to.be.revertedWithCustomError(sA, "BadOrder"); // wrong chain
    await increase(3601);
    await expect(sB.connect(solver).fill(orderId, od, filler, { value: 1e15 })).to.be.revertedWithCustomError(sB, "Expired");
  });

  it("trust bootstrap is one-shot: after lock() no remote can be added", async () => {
    await expect(sA.configureRemote(3333, owner.address)).to.be.revertedWithCustomError(sA, "IsLocked");
    await expect(sA.connect(user).configureRemote(3333, owner.address)).to.be.revertedWithCustomError(sA, "NotDeployer");
  });

  it("ERC-7683 resolve() previews the same order the open emits", async () => {
    const type = await sA.TRANSFER_INTENT_TYPE();
    const dl = (await now()) + 3600;
    const r = await sA.connect(user).resolve({ fillDeadline: dl, orderDataType: type, orderData: enc(intent()) });
    const { orderId } = await (async () => { const o = await sA.connect(user).open({ fillDeadline: dl, orderDataType: type, orderData: enc(intent()) }); const rc = await o.wait(); return { orderId: rc.logs.map((l)=>{try{return sA.interface.parseLog(l)}catch{return null}}).find((e)=>e&&e.name==="Open").args[0] }; })();
    expect(r.orderId).to.equal(orderId);
    expect(r.maxSpent[0].amount).to.equal(U(995));
  });
});
