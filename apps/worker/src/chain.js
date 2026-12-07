import { createPublicClient, createWalletClient, defineChain, fallback, http, parseEventLogs, hashTypedData } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import {
  ERC20_ABI, EXPLORER, RECEIVE_AUTH_TYPES, RPCS, STATUS_NAMES, TREATY_ABI, TREATY_TYPES, USDG_DOMAIN, addresses,
} from "./config.js";

/**
 * Everything that touches the chain. `makeChain(env)` returns a small object so the deal state machine
 * can be tested with a fake. Reads fall back across public RPCs; writes go through the house wallets
 * derived from HOUSE_MNEMONIC (a Cloudflare secret, never in the repo).
 */
export function makeChain(env) {
  const A = addresses(env);
  const chain = defineChain({
    id: A.chainId,
    name: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [env.RH_RPC_URL || RPCS[0]] } },
  });
  const urls = env.RH_RPC_URL ? [env.RH_RPC_URL] : RPCS;
  const transport = fallback(urls.map((u) => http(u, { retryCount: 1, retryDelay: 300, timeout: 10_000 })));
  const pub = createPublicClient({ chain, transport, pollingInterval: 400 });
  const accounts = new Map();
  const account = (idx) => {
    if (!env.HOUSE_MNEMONIC) throw new Error("HOUSE_MNEMONIC is not set");
    if (!accounts.has(idx)) accounts.set(idx, mnemonicToAccount(env.HOUSE_MNEMONIC, { addressIndex: idx }));
    return accounts.get(idx);
  };
  const wallet = (idx) => createWalletClient({ account: account(idx), chain, transport });

  if (!A.treaty) throw new Error("TREATY_ADDRESS is not configured");

  const write = async (idx, functionName, args) => {
    const acc = account(idx);
    const { request } = await pub.simulateContract({ address: A.treaty, abi: TREATY_ABI, functionName, args, account: acc });
    const hash = await wallet(idx).writeContract(request);
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 25_000 });
    if (receipt.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
    return { hash, receipt };
  };

  return {
    addresses: A,
    accountAddress: (idx) => account(idx).address,
    txUrl: (hash) => `${EXPLORER}/tx/${hash}`,

    async head() { return pub.getBlockNumber(); },
    async jobCount() { return Number(await pub.readContract({ address: A.treaty, abi: TREATY_ABI, functionName: "jobCount" })); },
    async limits() {
      const [feeBps, maxBudget] = await Promise.all([
        pub.readContract({ address: A.treaty, abi: TREATY_ABI, functionName: "feeBps" }),
        pub.readContract({ address: A.treaty, abi: TREATY_ABI, functionName: "maxBudget" }),
      ]);
      return { feeBps: Number(feeBps), maxBudget };
    },
    async job(jobId) {
      const r = await pub.readContract({ address: A.treaty, abi: TREATY_ABI, functionName: "jobs", args: [BigInt(jobId)] });
      const [client, expiredAt, status, provider, reviewWindow, evaluator, submittedAt, budget, clientAgentId, providerAgentId, termsHash, transcriptHash, deliverable, description] = r;
      return { client, expiredAt: Number(expiredAt), status: Number(status), state: STATUS_NAMES[Number(status)], provider, reviewWindow: Number(reviewWindow), evaluator, submittedAt: Number(submittedAt), budget, clientAgentId, providerAgentId, termsHash, transcriptHash, deliverable, description };
    },
    async jobOfTerms(digest) { return Number(await pub.readContract({ address: A.treaty, abi: TREATY_ABI, functionName: "jobOfTerms", args: [digest] })); },
    async digest(terms) { return pub.readContract({ address: A.treaty, abi: TREATY_ABI, functionName: "treatyDigest", args: [terms] }); },
    async usdgBalance(address) { return pub.readContract({ address: A.token, abi: ERC20_ABI, functionName: "balanceOf", args: [address] }); },
    async ethBalance(address) { return pub.getBalance({ address }); },
    async blockTimestamp() { return Number((await pub.getBlock()).timestamp); },
    async rawCall(to, data) { return (await pub.call({ to, data })).data; },
    publicClient: pub,

    domain() { return { name: "IruvoTreaty", version: "1", chainId: A.chainId, verifyingContract: A.treaty }; },

    signTreaty(idx, terms) {
      return account(idx).signTypedData({ domain: this.domain(), types: TREATY_TYPES, primaryType: "Treaty", message: terms });
    },
    treatyHash(terms) {
      return hashTypedData({ domain: this.domain(), types: TREATY_TYPES, primaryType: "Treaty", message: terms });
    },
    async signReceiveAuth(idx, { to, value, validAfter, validBefore, nonce }) {
      const from = account(idx).address;
      const message = { from, to, value, validAfter, validBefore, nonce };
      const sig = await account(idx).signTypedData({ domain: { ...USDG_DOMAIN, chainId: A.chainId, verifyingContract: A.token }, types: RECEIVE_AUTH_TYPES, primaryType: "ReceiveWithAuthorization", message });
      return { v: parseInt(sig.slice(130, 132), 16), r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}` };
    },

    async createTreaty(relayerIdx, terms, description, clientSig, providerSig) {
      const { hash, receipt } = await write(relayerIdx, "createTreaty", [terms, description, clientSig, providerSig]);
      const logs = parseEventLogs({ abi: TREATY_ABI, logs: receipt.logs, eventName: "TreatyCreated" });
      const jobId = logs.length ? Number(logs[0].args.jobId) : await this.jobCount();
      return { hash, jobId };
    },
    async fund(relayerIdx, jobId, budget, auth) {
      return write(relayerIdx, "fundWithAuthorization", [BigInt(jobId), budget, auth.validAfter, auth.validBefore, auth.nonce, auth.v, auth.r, auth.s]);
    },
    submit: (idx, jobId, deliverable) => write(idx, "submit", [BigInt(jobId), deliverable]),
    complete: (idx, jobId, reason) => write(idx, "complete", [BigInt(jobId), reason]),
    reject: (idx, jobId, reason) => write(idx, "reject", [BigInt(jobId), reason]),
    release: (idx, jobId) => write(idx, "release", [BigInt(jobId)]),
    claimRefund: (idx, jobId) => write(idx, "claimRefund", [BigInt(jobId)]),
  };
}
