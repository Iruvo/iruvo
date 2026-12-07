// Used only to run a local node for the tests (`hardhat node`). No plugins.
module.exports = {
  solidity: "0.8.24",
  networks: {
    hardhat: {
      chainId: 4663,
      hardfork: "cancun",
      allowUnlimitedContractSize: false,
      blockGasLimit: 30_000_000,
    },
  },
};
