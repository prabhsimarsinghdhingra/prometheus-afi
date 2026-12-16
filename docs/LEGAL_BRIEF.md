# Legal review brief (for qualified counsel)  *This is not legal advice.*

Purpose: give a lawyer everything needed to scope an opinion quickly. The author's jurisdiction and the target jurisdictions have **not**
been confirmed in this project; fill them in first. Do not offer any product to the public before receiving written advice.

## 1. What the software does, by product
| Module | Plain-English function | Questions counsel must answer |
|---|---|---|
| PrometheusMarket | Collateralised payout if a measured event occurs; premiums paid to underwriters | Insurance contract, derivative/swap, gaming/wagering, or something else, per jurisdiction? Does parametric + no indemnity change that? Who needs a licence: creator, underwriter, buyer, interface operator, agent operator? |
| Tranche tokens (ERC-1155) | Transferable claims on underwriting returns/losses | Security / investment contract / collective investment scheme / structured product? Offering and transfer restrictions? |
| SyntheticMarket | Range-payoff contracts on oracle variables | Swap / CFD / derivative; retail restrictions; reporting |
| CreditMarket | Pooled fixed-rate lending against collateral | Lending / deposit-taking / collective investment licensing; consumer credit rules; is the pool token a security? |
| IntentSettler + solvers | Third parties front funds across chains and are reimbursed | Money transmission / payment services / broker status for solvers and interface operators |
| NettingSettlement | Atomic netting of signed obligations | Clearing / settlement-system regulation; finality |
| MandateAccount, agents | Autonomous software acting for an owner | Agency, liability for agent errors, algorithmic trading rules |
| Protocol fees | Skimmed to a fee recipient | Who is the recipient; is that a regulated intermediary; tax treatment |

## 2. Structural choices that affect the answer
* **Who controls what:** after `lock()` there is no admin key on market/registry/oracle/ledger; the deployer's only power is the one-time bootstrap. Counsel should assess "sufficient decentralisation" claims against facts (fee recipient, front-end operator, agent operators).
* **Interface and agent operators are the regulated touchpoints**, not the contracts. The agent policy layer has a `denylist` hook so an operator can enforce its own sanctions/compliance list (`policy.Limits.denylist`). The protocol itself is permissionless by design and cannot screen users.
* **Test assets only:** `MockERC20`/`MockRatioFeed`/`MockMessenger` must never be used with value; `deploy.js` refuses mainnet without an explicit unaudited-risk override.

## 3. Documents to request from counsel
1. Product-by-product classification memo for each target jurisdiction (US federal/state, UK, EU, Singapore, UAE, your home jurisdiction, any other).
2. Opinion on token classification and permitted holders; sales/transfer restrictions.
3. Sanctions/AML position for (a) the protocol, (b) a hosted interface, (c) an agent operator; recommended screening.
4. Entity structure: development company vs. foundation/DAO; who holds IP, who is the fee recipient; liability shielding.
5. Terms of use, risk disclosures (oracle, bridge/messaging, smart-contract, correlation, no guarantee of payout) and marketing rules.
6. Tax: treatment of fees, premiums, tranche returns and founder compensation (your home jurisdiction plus any establishment jurisdiction).
7. Data protection (indexer stores wallet addresses and events).
8. IP/open-source licence choice (code is currently MIT) and whether to protect the PRISM name/specification.

## 4. Decisions only you and counsel can make
Target markets and the order of launch; whether to geofence a hosted interface; whether any product is excluded entirely (e.g. retail-facing
derivatives); whether to operate agents commercially; whether to launch only with institutional/eligible participants first.
