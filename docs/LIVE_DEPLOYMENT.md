# Live testnet deployment (generated 2026-12-17T04:02:46.599Z)

All contracts below are deployed and **locked** (no admin keys remain), and their **source code is verified on the block explorers** (open an address and click the Contract tab). Test token and price feeds are testnet mocks.

## Ethereum Sepolia (chain id 11155111)

| Contract | Address |
|---|---|
| PrismRegistry | [`0x206e68beB5dbc349a43C40bFC18961a48fFb898F`](https://sepolia.etherscan.io/address/0x206e68beB5dbc349a43C40bFC18961a48fFb898F) |
| PrometheusMarket (risk auctions, tranching, payouts) | [`0xDD605805c7E53cC86C54890b4e24eE6a06BC3344`](https://sepolia.etherscan.io/address/0xDD605805c7E53cC86C54890b4e24eE6a06BC3344) |
| CollateralLedger | [`0xD8bdc8e96F9B1C79dc5291A04F0ac05679016FBb`](https://sepolia.etherscan.io/address/0xD8bdc8e96F9B1C79dc5291A04F0ac05679016FBb) |
| SyntheticMarket | [`0x374b80999da8818e41CCda1476917d5e2228d0d9`](https://sepolia.etherscan.io/address/0x374b80999da8818e41CCda1476917d5e2228d0d9) |
| NettingSettlement | [`0x8ada38057fA5431f69db4C820cCED1622d3374B4`](https://sepolia.etherscan.io/address/0x8ada38057fA5431f69db4C820cCED1622d3374B4) |
| CCIPMessenger (ccip) | [`0x6c7D3D20a134A296A4E1Cf497DD75f6f9e6D74EB`](https://sepolia.etherscan.io/address/0x6c7D3D20a134A296A4E1Cf497DD75f6f9e6D74EB) |
| IntentSettler (ERC-7683-style cross-chain intents) | [`0x9426ddb05FDbe7889C4267C8689d18168AEC7557`](https://sepolia.etherscan.io/address/0x9426ddb05FDbe7889C4267C8689d18168AEC7557) |
| Test token (mock pUSD) | [`0xe136689bb94279088A0F2bF4C3bc337A64724a4A`](https://sepolia.etherscan.io/address/0xe136689bb94279088A0F2bF4C3bc337A64724a4A) |
| MultiSourceOracle (test) | [`0xf545Ab41ce67155a182c34E6C0CeD8D66408a9e7`](https://sepolia.etherscan.io/address/0xf545Ab41ce67155a182c34E6C0CeD8D66408a9e7) |

Superseded (an ABI bug found in live testing, fixed and redeployed): messenger [`0x2Bafb3dFc877f2DA0cE20A872FD2bb6EBE0B7E40`](https://sepolia.etherscan.io/address/0x2Bafb3dFc877f2DA0cE20A872FD2bb6EBE0B7E40), settler [`0x9309D8F09A265da62034837353e50c634afd82a1`](https://sepolia.etherscan.io/address/0x9309D8F09A265da62034837353e50c634afd82a1).

## Base Sepolia (chain id 84532)

| Contract | Address |
|---|---|
| PrismRegistry | [`0x206e68beB5dbc349a43C40bFC18961a48fFb898F`](https://sepolia.basescan.org/address/0x206e68beB5dbc349a43C40bFC18961a48fFb898F) |
| PrometheusMarket (risk auctions, tranching, payouts) | [`0xDD605805c7E53cC86C54890b4e24eE6a06BC3344`](https://sepolia.basescan.org/address/0xDD605805c7E53cC86C54890b4e24eE6a06BC3344) |
| CollateralLedger | [`0xD8bdc8e96F9B1C79dc5291A04F0ac05679016FBb`](https://sepolia.basescan.org/address/0xD8bdc8e96F9B1C79dc5291A04F0ac05679016FBb) |
| SyntheticMarket | [`0x374b80999da8818e41CCda1476917d5e2228d0d9`](https://sepolia.basescan.org/address/0x374b80999da8818e41CCda1476917d5e2228d0d9) |
| NettingSettlement | [`0x8ada38057fA5431f69db4C820cCED1622d3374B4`](https://sepolia.basescan.org/address/0x8ada38057fA5431f69db4C820cCED1622d3374B4) |
| CCIPMessenger (ccip) | [`0x6c7D3D20a134A296A4E1Cf497DD75f6f9e6D74EB`](https://sepolia.basescan.org/address/0x6c7D3D20a134A296A4E1Cf497DD75f6f9e6D74EB) |
| IntentSettler (ERC-7683-style cross-chain intents) | [`0x9426ddb05FDbe7889C4267C8689d18168AEC7557`](https://sepolia.basescan.org/address/0x9426ddb05FDbe7889C4267C8689d18168AEC7557) |
| Test token (mock pUSD) | [`0xe136689bb94279088A0F2bF4C3bc337A64724a4A`](https://sepolia.basescan.org/address/0xe136689bb94279088A0F2bF4C3bc337A64724a4A) |
| MultiSourceOracle (test) | [`0xf545Ab41ce67155a182c34E6C0CeD8D66408a9e7`](https://sepolia.basescan.org/address/0xf545Ab41ce67155a182c34E6C0CeD8D66408a9e7) |

Superseded (an ABI bug found in live testing, fixed and redeployed): messenger [`0x2Bafb3dFc877f2DA0cE20A872FD2bb6EBE0B7E40`](https://sepolia.basescan.org/address/0x2Bafb3dFc877f2DA0cE20A872FD2bb6EBE0B7E40), settler [`0x9309D8F09A265da62034837353e50c634afd82a1`](https://sepolia.basescan.org/address/0x9309D8F09A265da62034837353e50c634afd82a1).

## Live risk market on Sepolia (1 series)

| Series | State | Cover sold | Severity | Payout |
|---|---|---|---|---|
| #1 | Settled | 100000 | 0.4667 | 46666.666666 |

Full history: [`0xDD605805c7E53cC86C54890b4e24eE6a06BC3344`](https://sepolia.etherscan.io/address/0xDD605805c7E53cC86C54890b4e24eE6a06BC3344) (Transactions and Events tabs).

## Live cross-chain transfers (Chainlink CCIP)

| Direction | Locked on origin | Paid on destination | Settled | Order id |
|---|---|---|---|---|
| sepolia → baseSepolia | [`0x2ab2444e98…`](https://sepolia.etherscan.io/tx/0x2ab2444e98ab8b428667d61e83531c9ee13b435dfa5857d8829fbeb4b534ffd6) | [`0xf6482d942c…`](https://sepolia.basescan.org/tx/0xf6482d942c5eb214b9145d6f8317a84a96a34e6a01d52ee87a90fde8ba9e29cc) | yes, solver received 997 | `0x4e25650bdd…` |
| baseSepolia → sepolia | [`0xe27de6f566…`](https://sepolia.basescan.org/tx/0xe27de6f56692f21378e102a5e41860bd23ace69263c0c66b76aca71f3a7d8123) | [`0x0e0154005b…`](https://sepolia.etherscan.io/tx/0x0e0154005b719f3fcfde9a21050caa7087bc09afd3097d05a253e1bb73188e8a) | yes, solver received 997 | `0x86314cd914…` |
| sepolia → baseSepolia | [`0x31ef7ffca8…`](https://sepolia.etherscan.io/tx/0x31ef7ffca809875f1d642548cd7a171ec3bb9cb93d9fcfaa57ebfeeede8bd3e8) | [`0xa936923af6…`](https://sepolia.basescan.org/tx/0xa936923af698170a15f16bf9757234aea187dd86f0ecf9faa966b8367bbbb74d) | yes, solver received 997 | `0x7d8c9a88b3…` |

Each row: user escrow locked on the origin chain, a solver paid the recipient on the destination chain, then a CCIP message released the escrow back on the origin chain (about 15 minutes end to end).
