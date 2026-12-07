import { parseAbi } from "viem";

export const VERSION = "0.1.0";
export const CHAIN_ID = 4663;
export const EXPLORER = "https://robinhoodchain.blockscout.com";
export const ADDR = /^0x[0-9a-fA-F]{40}$/;
export const ZERO = "0x0000000000000000000000000000000000000000";

// Fixed, public addresses on Robinhood Chain. USDG is never resolved by symbol: many impostors share the ticker.
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
export const IDENTITY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
export const REPUTATION = "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63";

// The official RPC answers 429 to Cloudflare Worker IPs, so public no-key providers go first.
export const RPCS = ["https://robinhood.drpc.org", "https://robinhood-rpc.publicnode.com", "https://robinhood.rpc.blxrbdn.com", "https://rpc.mainnet.chain.robinhood.com"];

export const STATUS_NAMES = ["Open", "Funded", "Submitted", "Completed", "Rejected", "Expired"];

export const TREATY_TYPES = {
  Treaty: [
    { name: "client", type: "address" },
    { name: "provider", type: "address" },
    { name: "evaluator", type: "address" },
    { name: "budget", type: "uint256" },
    { name: "expiredAt", type: "uint64" },
    { name: "reviewWindow", type: "uint64" },
    { name: "clientAgentId", type: "uint256" },
    { name: "providerAgentId", type: "uint256" },
    { name: "descriptionHash", type: "bytes32" },
    { name: "transcriptHash", type: "bytes32" },
    { name: "nonce", type: "uint256" },
  ],
};

export const RECEIVE_AUTH_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

// USDG's EIP-712 domain, checked against its DOMAIN_SEPARATOR on chain 4663.
export const USDG_DOMAIN = { name: "Global Dollar", version: "1", chainId: CHAIN_ID, verifyingContract: USDG };

const TERMS = "(address client,address provider,address evaluator,uint256 budget,uint64 expiredAt,uint64 reviewWindow,uint256 clientAgentId,uint256 providerAgentId,bytes32 descriptionHash,bytes32 transcriptHash,uint256 nonce)";

export const TREATY_ABI = parseAbi([
  `function createTreaty(${TERMS} t, string description, bytes clientSig, bytes providerSig) returns (uint256 jobId)`,
  "function fundWithAuthorization(uint256 jobId, uint256 expectedBudget, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function submit(uint256 jobId, bytes32 deliverable)",
  "function complete(uint256 jobId, bytes32 reason)",
  "function reject(uint256 jobId, bytes32 reason)",
  "function release(uint256 jobId)",
  "function claimRefund(uint256 jobId)",
  "function jobCount() view returns (uint256)",
  "function jobOfTerms(bytes32) view returns (uint256)",
  `function treatyDigest(${TERMS} t) view returns (bytes32)`,
  "function jobs(uint256) view returns (address client, uint64 expiredAt, uint8 status, address provider, uint64 reviewWindow, address evaluator, uint64 submittedAt, uint256 budget, uint256 clientAgentId, uint256 providerAgentId, bytes32 termsHash, bytes32 transcriptHash, bytes32 deliverable, string description)",
  "function feeBps() view returns (uint16)",
  "function maxBudget() view returns (uint256)",
  "function treasury() view returns (address)",
  "event JobCreated(uint256 indexed jobId, address indexed client, address indexed provider, address evaluator, uint256 expiredAt)",
  "event TreatyCreated(uint256 indexed jobId, bytes32 indexed termsHash, bytes32 transcriptHash, uint256 clientAgentId, uint256 providerAgentId, uint64 reviewWindow)",
]);

export const ERC20_ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
]);

export const IDENTITY_ABI = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function ownerOf(uint256) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

/** Contract addresses, with env overrides so tests and a local node can point elsewhere. */
export function addresses(env) {
  const pick = (v, d) => (ADDR.test(v || "") ? v : d);
  return {
    chainId: Number(env.CHAIN_ID || CHAIN_ID),
    treaty: pick(env.TREATY_ADDRESS, null),
    token: pick(env.TOKEN_ADDRESS, USDG),
    identity: pick(env.IDENTITY_ADDRESS, IDENTITY),
    reputation: pick(env.REPUTATION_ADDRESS, REPUTATION),
  };
}

export const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);
