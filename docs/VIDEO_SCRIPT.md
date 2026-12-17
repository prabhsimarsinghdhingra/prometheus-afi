# Demo video: script, checklist and Q&A

Target length **6 to 8 minutes**. Speak in your own words; the lines in quotes are suggestions. Record the whole screen with your microphone on.

## Before recording (15 minutes)
1. **Terminal:** open Ubuntu, `cd ~/prometheus-afi && . .venv/bin/activate && set -a && . ./.env && set +a`. Increase the font (Ctrl and + a few times) and run `clear`.
2. **Browser tabs, pre-opened in this order:**
   1. GitHub repo home (README shown)
   2. `docs/SUBMISSION.md` on GitHub
   3. Sepolia Etherscan: PrometheusMarket address, **Contract** tab (green check) and the **Events** tab (SeriesSettled)
   4. A cross-chain open tx on Sepolia and the matching fill tx on Base Sepolia (links in `docs/LIVE_DEPLOYMENT.md`)
   5. https://ccip.chain.link with the fill transaction hash searched, showing the message delivered
3. **Hide secrets:** never show `.env`, never `cat config.json`, close password managers and WhatsApp.
4. Do one **dry run** without recording. Run the local demo once beforehand so the compiler cache is warm (otherwise the first compile is slow).

## Recording tool (Windows)
OBS Studio (free, obsproject.com): Sources, Add, **Display Capture**; Mic is under Audio; Settings, Output, set the recording format to mp4; **Start Recording**. Alternatives: Win+Shift+R (Snipping Tool screen recording) or start a Teams/Zoom meeting alone, share your screen and record.

## Timeline and what to say
| Time | Show | Say (suggested) |
|---|---|---|
| 0:00 to 0:45 | GitHub README + `docs/SUBMISSION.md` table | "This is PROMETHEUS: a backend-only, permissionless financial infrastructure protocol. It originates and auctions risk, tranches it, settles through a loss waterfall, lends against collateral, nets obligations and moves assets across chains. No front end, no accounts, no admin keys once locked. This table maps each requirement in the brief to the evidence." |
| 0:45 to 3:15 | Terminal: `bash scripts/local_demo.sh` | "First, everything on two local chains. Part A: four underwriting agents price three risk tranches and compete in an auction, a buyer buys protection, a depeg is detected after an observation window, and losses flow junior first. Part B: a user locks funds on chain A, a solver pays on chain B, a cross-chain message releases the escrow. Part C: credit that counts verified protection toward borrowing capacity, and the default waterfall. Parts D and E: correlated tail risk, on-chain netting, and automatic risk discovery that refuses an unsafe oracle." (Talk over the output; the demo takes about 2 minutes.) |
| 3:15 to 3:45 | `npx hardhat test 2>&1 | tail -8` | "45 contract tests including randomised solvency tests, plus 17 Python tests." |
| 3:45 to 6:00 | Run `bash scripts/demo_video_live.sh`, press Enter between steps | "Now the live part, on real testnets. Step 1: both deployments are wired to Chainlink's real CCIP routers and locked. Step 2: a live risk market on Sepolia that ran through an auction, a depeg and a payout of 46,666 on 100,000 of cover. Step 3: live cross-chain transfers in both directions. Step 4: the contracts report locked, so no admin remains." |
| 6:00 to 7:00 | Browser: Etherscan Contract tab (verified), Events tab, fill tx, CCIP explorer page | "Source code is verified on the explorer. Here is the SeriesSettled event. Here is a cross-chain transfer: the escrow lock on Sepolia, the payout on Base Sepolia, and Chainlink's delivery of the message back." |
| 7:00 to 7:45 | `docs/SUBMISSION.md` limits section | "To be clear about scope: it works on EVM chains and is testnet only. Solana is a written design, not code. There has been no independent audit, and the test token and price feeds are mocks. Found in live testing: a message-layout bug that mocks could not catch, now fixed with a regression test." |

## If something fails while recording
Stop, fix, restart the segment; you can cut segments together later. The live demo is read-only and sends no transactions, so it is safe to rerun.

## Likely questions, with honest answers
1. **Why intents, not a bridge?** No pooled treasury to hack. Users lock funds in an escrow; a solver pays from its own inventory; a CCIP message releases the escrow. Funds are refundable after the deadline plus grace.
2. **Is it "all networks"?** All EVM chains reachable by a messaging adapter (CCIP implemented, tested between two chains). Non-EVM chains are a design only; I would not claim more.
3. **What does "locked" mean and why?** After wiring the chains once, `lock()` removes the deployer's only privileged functions. The cost is that adding a chain needs a new deployment; a timelocked add-chain function is a v1.1 idea.
4. **How are losses allocated?** Junior first, then mezzanine, then senior. Total loss equals coverage times severity, never more than collateral. Tested to the wei with randomised tests.
5. **What are the biggest risks?** Oracle truth (mitigated by median, quorum, per-family votes and an observation window, not eliminated), messaging-layer trust, and the lack of an audit.
6. **What did live testing teach you?** The CCIP message struct had two fields in the wrong order. My mock router shared the same wrong struct, so tests passed. Only the real router caught it. Now a test pins the function signatures to Chainlink's published ones.
7. **What is mocked?** The test token, the price feeds and, in local demos only, the cross-chain message relay. On testnets the messaging is real CCIP.
8. **How was it built?** With AI coding assistance; I ran, debugged and deployed every part and can explain any of it. (Be ready to explain the waterfall, the auction ordering proof and the intent lifecycle from `docs/MASTER_SPEC.md`.)
