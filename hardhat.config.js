require("dotenv").config();
require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");
try { require("@nomicfoundation/hardhat-verify"); } catch (e) { /* optional: npm i -D @nomicfoundation/hardhat-verify@^2 */ }
const { subtask } = require("hardhat/config");
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");

// Offline/sandbox mode: compile with the bundled solc-js instead of downloading a native compiler.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  if (process.env.USE_SOLCJS === "1") {
    return {
      compilerPath: require.resolve("solc/soljson.js"),
      isSolcJs: true,
      version: args.solcVersion,
      longVersion: require("solc").version(),
    };
  }
  return runSuper();
});

const accounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [];
const net = (envKey, chainId) => ({ url: process.env[envKey] || "http://127.0.0.1:8545", chainId, accounts });

module.exports = {
  etherscan: { apiKey: process.env.ETHERSCAN_API_KEY || "" },
  sourcify: { enabled: false },
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris" }, // paris = no PUSH0, runs on nearly every EVM chain
  },
  networks: {
    hardhat: { chainId: Number(process.env.HARDHAT_CHAIN_ID || 31337) },
    local: { url: process.env.LOCAL_RPC || "http://127.0.0.1:8545", chainId: Number(process.env.HARDHAT_CHAIN_ID || 31337) },
    local2: { url: "http://127.0.0.1:8546", chainId: 31338 },
    sepolia: net("RPC_SEPOLIA", 11155111),
    baseSepolia: net("RPC_BASE_SEPOLIA", 84532),
    arbitrumSepolia: net("RPC_ARBITRUM_SEPOLIA", 421614),
    optimismSepolia: net("RPC_OPTIMISM_SEPOLIA", 11155420),
    // Mainnets: DO NOT use before an independent audit. Present so the same code path works on any EVM chain.
    mainnet: net("RPC_MAINNET", 1),
    base: net("RPC_BASE", 8453),
    arbitrum: net("RPC_ARBITRUM", 42161),
    optimism: net("RPC_OPTIMISM", 10),
  },
};
