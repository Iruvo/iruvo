// Contract tests: starts a local hardhat node (chain id 4663), deploys IruvoTreaty + mocks, runs node:test.
// npm run build && npm test
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import {
  createPublicClient, createWalletClient, createTestClient, http, defineChain,
  keccak256, toHex, stringToHex, parseUnits, getAddress, zeroAddress, zeroHash, encodeFunctionData,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const PORT = 8546;
const art = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, "build", p), "utf8"));

// Hardhat's well-known development keys. Test-only.
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
];
const [treasuryAcc, clientAcc, providerAcc, evaluatorAcc, relayerAcc] = KEYS.map((k) => privateKeyToAccount(k));

const chain = defineChain({ id: 4663, name: "local", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [`http://127.0.0.1:${PORT}`] } } });
const pub = createPublicClient({ chain, transport: http() });
const testc = createTestClient({ chain, transport: http(), mode: "hardhat" });
const wallet = (account) => createWalletClient({ account, chain, transport: http() });

const USDG = (n) => parseUnits(String(n), 6);
const FEE_BPS = 100; // 1%
const CAP = USDG(250);
const DAY = 86400n;

let node;
let T, Tabi, token, idReg, repReg;
const abis = {};

async function waitForNode() {
  for (let i = 0; i < 80; i++) {
    try { await pub.getChainId(); return; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  throw new Error("hardhat node did not start");
}

async function deploy(name, a, args = [], account = relayerAcc) {
  const hash = await wallet(account).deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  return r.contractAddress;
}

async function send(account, address, abi, functionName, args = []) {
  const hash = await wallet(account).writeContract({ address, abi, functionName, args });
  return pub.waitForTransactionReceipt({ hash });
}
const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });

async function expectRevert(p, name) {
  try { await p; } catch (e) {
    const text = `${e.shortMessage || ""} ${e.message || ""} ${e.cause?.data?.errorName || ""} ${e.cause?.cause?.data?.errorName || ""}`;
    assert.ok(text.includes(name), `expected revert ${name}, got: ${text.slice(0, 300)}`);
    return;
  }
  assert.fail(`expected revert ${name}, but the call succeeded`);
}

async function now() { return (await pub.getBlock()).timestamp; }
async function warp(sec) { await testc.increaseTime({ seconds: Number(sec) }); await testc.mine({ blocks: 1 }); }

const bal = (a) => read(token, abis.token.abi, "balanceOf", [a]);

const TYPES = {
  Treaty: [
    { name: "client", type: "address" }, { name: "provider", type: "address" }, { name: "evaluator", type: "address" },
    { name: "budget", type: "uint256" }, { name: "expiredAt", type: "uint64" }, { name: "reviewWindow", type: "uint64" },
    { name: "clientAgentId", type: "uint256" }, { name: "providerAgentId", type: "uint256" },
    { name: "descriptionHash", type: "bytes32" }, { name: "transcriptHash", type: "bytes32" }, { name: "nonce", type: "uint256" },
  ],
};
const domain = () => ({ name: "IruvoTreaty", version: "1", chainId: 4663, verifyingContract: T });

let nonceCounter = 1n;
async function makeTerms(over = {}) {
  const description = over.description ?? "Summarise 5 new Pons launches into one paragraph each.";
  const terms = {
    client: clientAcc.address, provider: providerAcc.address, evaluator: evaluatorAcc.address,
    budget: USDG(10), expiredAt: (await now()) + 3n * DAY, reviewWindow: 0n,
    clientAgentId: 0n, providerAgentId: 0n,
    descriptionHash: keccak256(stringToHex(description)),
    transcriptHash: keccak256(stringToHex("transcript:" + nonceCounter)),
    nonce: nonceCounter++,
    ...over,
  };
  delete terms.description;
  return { terms, description };
}
const sign = (account, terms) => account.signTypedData({ domain: domain(), types: TYPES, primaryType: "Treaty", message: terms });

async function createTreaty(over = {}, signers = {}) {
  const { terms, description } = await makeTerms(over);
  const cs = await sign(signers.client ?? clientAcc, terms);
  const ps = await sign(signers.provider ?? providerAcc, terms);
  const receipt = await send(relayerAcc, T, Tabi, "createTreaty", [terms, description, cs, ps]);
  const jobId = await read(T, Tabi, "jobCount");
  return { terms, description, jobId, receipt };
}

async function fundByApproval(jobId, budget) {
  await send(clientAcc, token, abis.token.abi, "approve", [T, budget]);
  return send(clientAcc, T, Tabi, "fund", [jobId, budget]);
}

async function authFor(budget, overrides = {}) {
  const t = await now();
  const msg = {
    from: clientAcc.address, to: T, value: budget, validAfter: 0n, validBefore: t + 3600n,
    nonce: keccak256(stringToHex("auth" + Math.random())), ...overrides,
  };
  const sig = await clientAcc.signTypedData({
    domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: token },
    types: { ReceiveWithAuthorization: [
      { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" } ] },
    primaryType: "ReceiveWithAuthorization", message: msg,
  });
  const r = "0x" + sig.slice(2, 66), s = "0x" + sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
  return { msg, v, r, s };
}

before(async () => {
  node = spawn(process.execPath, [path.join(ROOT, "node_modules", "hardhat", "internal", "cli", "bootstrap.js"), "node", "--port", String(PORT), "--hostname", "127.0.0.1"], { cwd: ROOT, stdio: "ignore" });
  await waitForNode();
  abis.token = art("mocks/MockUSDG.json"); abis.id = art("mocks/MockIdentity.json"); abis.rep = art("mocks/MockReputation.json"); abis.wallet = art("mocks/MockWallet.json");
  abis.treaty = art("IruvoTreaty.json"); Tabi = abis.treaty.abi;
  token = await deploy("token", abis.token);
  idReg = await deploy("id", abis.id);
  repReg = await deploy("rep", abis.rep);
  T = await deploy("treaty", abis.treaty, [token, FEE_BPS, treasuryAcc.address, CAP, idReg, repReg, "https://iruvo.test/treaty/"]);
  for (const a of [clientAcc, providerAcc, evaluatorAcc]) await send(relayerAcc, token, abis.token.abi, "mint", [a.address, USDG(10_000)]);
});

after(() => { node?.kill(); });

describe("ERC-8183 compatible lifecycle", () => {
  test("createJob -> setBudget -> fund -> submit -> complete pays provider minus fee", async () => {
    const exp = (await now()) + DAY;
    await send(clientAcc, T, Tabi, "createJob", [providerAcc.address, evaluatorAcc.address, exp, "plain job", zeroAddress]);
    const id = await read(T, Tabi, "jobCount");
    await send(providerAcc, T, Tabi, "setBudget", [id, USDG(100)]);
    await fundByApproval(id, USDG(100));
    assert.equal((await read(T, Tabi, "jobs", [id]))[2], 1); // Funded
    const p0 = await bal(providerAcc.address), t0 = await bal(treasuryAcc.address);
    await send(providerAcc, T, Tabi, "submit", [id, keccak256(stringToHex("result"))]);
    await send(evaluatorAcc, T, Tabi, "complete", [id, zeroHash]);
    assert.equal(await bal(providerAcc.address) - p0, USDG(99));
    assert.equal(await bal(treasuryAcc.address) - t0, USDG(1));
    assert.equal(await bal(T), 0n);
    assert.equal((await read(T, Tabi, "jobs", [id]))[2], 3); // Completed
  });

  test("a non-zero hook is refused", async () => {
    await expectRevert(send(clientAcc, T, Tabi, "createJob", [providerAcc.address, evaluatorAcc.address, (await now()) + DAY, "x", clientAcc.address]), "BadParams");
  });

  test("setProvider only by client, once, and not to the client itself", async () => {
    const id0 = await (async () => { await send(clientAcc, T, Tabi, "createJob", [zeroAddress, evaluatorAcc.address, (await now()) + DAY, "open", zeroAddress]); return read(T, Tabi, "jobCount"); })();
    await expectRevert(send(providerAcc, T, Tabi, "setProvider", [id0, providerAcc.address]), "Unauthorized");
    await expectRevert(send(clientAcc, T, Tabi, "setProvider", [id0, clientAcc.address]), "BadParams");
    await send(clientAcc, T, Tabi, "setProvider", [id0, providerAcc.address]);
    await expectRevert(send(clientAcc, T, Tabi, "setProvider", [id0, providerAcc.address]), "BadState");
  });

  test("budget above the cap is refused", async () => {
    await send(clientAcc, T, Tabi, "createJob", [providerAcc.address, evaluatorAcc.address, (await now()) + DAY, "cap", zeroAddress]);
    const id = await read(T, Tabi, "jobCount");
    await expectRevert(send(clientAcc, T, Tabi, "setBudget", [id, CAP + 1n]), "OverCap");
  });

  test("fund checks expectedBudget and caller", async () => {
    await send(clientAcc, T, Tabi, "createJob", [providerAcc.address, evaluatorAcc.address, (await now()) + DAY, "fund", zeroAddress]);
    const id = await read(T, Tabi, "jobCount");
    await send(clientAcc, T, Tabi, "setBudget", [id, USDG(5)]);
    await send(clientAcc, token, abis.token.abi, "approve", [T, USDG(5)]);
    await expectRevert(send(clientAcc, T, Tabi, "fund", [id, USDG(6)]), "BudgetMismatch");
    await expectRevert(send(providerAcc, T, Tabi, "fund", [id, USDG(5)]), "Unauthorized");
    await send(clientAcc, T, Tabi, "fund", [id, USDG(5)]);
    await expectRevert(send(clientAcc, T, Tabi, "fund", [id, USDG(5)]), "BadState");
  });
});

describe("treaty: both sign the same terms", () => {
  test("createTreaty by a relayer, gasless fund, settle, feedback for both agents", async () => {
    const clientAgent = await (async () => { await send(relayerAcc, idReg, abis.id.abi, "register", [clientAcc.address]); return read(idReg, abis.id.abi, "next").then((n) => n - 1n); })();
    const providerAgent = await (async () => { await send(relayerAcc, idReg, abis.id.abi, "register", [providerAcc.address]); return read(idReg, abis.id.abi, "next").then((n) => n - 1n); })();
    const { terms, jobId, receipt } = await createTreaty({ clientAgentId: clientAgent, providerAgentId: providerAgent });
    assert.equal(receipt.status, "success");
    const job = await read(T, Tabi, "jobs", [jobId]);
    assert.equal(job[0], getAddress(clientAcc.address));
    assert.equal(job[7], terms.budget); // budget
    const digest = await read(T, Tabi, "treatyDigest", [terms]);
    assert.equal(await read(T, Tabi, "jobOfTerms", [digest]), jobId);

    // relayer funds with the client's EIP-3009 signature; client pays no gas and sets no approval
    const a = await authFor(terms.budget);
    const c0 = await bal(clientAcc.address), e0 = await bal(T);
    await send(relayerAcc, T, Tabi, "fundWithAuthorization", [jobId, terms.budget, a.msg.validAfter, a.msg.validBefore, a.msg.nonce, a.v, a.r, a.s]);
    assert.equal(c0 - (await bal(clientAcc.address)), terms.budget);
    assert.equal((await bal(T)) - e0, terms.budget);

    await send(providerAcc, T, Tabi, "submit", [jobId, keccak256(stringToHex("deliverable"))]);
    const p0 = await bal(providerAcc.address);
    await send(evaluatorAcc, T, Tabi, "complete", [jobId, keccak256(stringToHex("checks passed"))]);
    assert.equal(await bal(providerAcc.address) - p0, terms.budget - terms.budget * 100n / 10000n);

    const n = await read(repReg, abis.rep.abi, "count");
    assert.equal(n >= 2n, true);
    const fb1 = await read(repReg, abis.rep.abi, "feedback", [n - 2n]);
    const fb2 = await read(repReg, abis.rep.abi, "feedback", [n - 1n]);
    const ids = [fb1[0], fb2[0]].sort();
    assert.deepEqual(ids, [clientAgent, providerAgent].sort());
    assert.equal(fb1[1], 100n);
    assert.equal(fb1[3], "completed");
    assert.equal(fb1[4], `https://iruvo.test/treaty/${jobId}`);
    assert.equal(fb1[5], digest); // feedbackHash = terms digest
    assert.equal(getAddress(fb1[6]), getAddress(T)); // author is the escrow contract
  });

  test("a wrong signature is refused", async () => {
    const { terms, description } = await makeTerms();
    const cs = await sign(clientAcc, terms);
    const forged = await sign(relayerAcc, terms); // not the provider
    await expectRevert(send(relayerAcc, T, Tabi, "createTreaty", [terms, description, cs, forged]), "BadSignature");
    await expectRevert(send(relayerAcc, T, Tabi, "createTreaty", [terms, description, forged, forged]), "BadSignature");
  });

  test("tampering with the terms after signing is refused", async () => {
    const { terms, description } = await makeTerms();
    const cs = await sign(clientAcc, terms), ps = await sign(providerAcc, terms);
    await expectRevert(send(relayerAcc, T, Tabi, "createTreaty", [{ ...terms, budget: terms.budget + 1n }, description, cs, ps]), "BadSignature");
  });

  test("the same signed terms cannot be replayed", async () => {
    const { terms, description } = await makeTerms();
    const cs = await sign(clientAcc, terms), ps = await sign(providerAcc, terms);
    await send(relayerAcc, T, Tabi, "createTreaty", [terms, description, cs, ps]);
    await expectRevert(send(relayerAcc, T, Tabi, "createTreaty", [terms, description, cs, ps]), "TermsUsed");
  });

  test("description must match its signed hash", async () => {
    const { terms } = await makeTerms();
    const cs = await sign(clientAcc, terms), ps = await sign(providerAcc, terms);
    await expectRevert(send(relayerAcc, T, Tabi, "createTreaty", [terms, "something else", cs, ps]), "BadParams");
  });

  test("terms over the cap, with the same party on both sides, or already expired are refused", async () => {
    await expectRevert(createTreaty({ budget: CAP + 1n }), "OverCap");
    await expectRevert(createTreaty({ provider: clientAcc.address }, { provider: clientAcc }), "BadParams");
    await expectRevert(createTreaty({ expiredAt: (await now()) - 10n }), "BadParams");
  });

  test("an agent id the party does not control is refused", async () => {
    await send(relayerAcc, idReg, abis.id.abi, "register", [evaluatorAcc.address]);
    const foreign = (await read(idReg, abis.id.abi, "next")) - 1n;
    await expectRevert(createTreaty({ providerAgentId: foreign }), "AgentNotControlled");
  });

  test("an agent wallet set on the identity registry also counts", async () => {
    await send(relayerAcc, idReg, abis.id.abi, "register", [evaluatorAcc.address]);
    const id = (await read(idReg, abis.id.abi, "next")) - 1n;
    await send(relayerAcc, idReg, abis.id.abi, "setWallet", [id, providerAcc.address]);
    const { jobId } = await createTreaty({ providerAgentId: id });
    assert.ok(jobId > 0n);
  });

  test("treaty budget is locked and the job cannot be funded with the wrong amount", async () => {
    const { terms, jobId } = await createTreaty();
    await expectRevert(send(clientAcc, T, Tabi, "setBudget", [jobId, USDG(1)]), "TermsLocked");
    await expectRevert(fundByApproval(jobId, terms.budget - 1n), "BudgetMismatch");
  });

  test("an authorization signed for a different amount fails and funds nothing", async () => {
    const { terms, jobId } = await createTreaty();
    const a = await authFor(terms.budget - 1n);
    await expectRevert(send(relayerAcc, T, Tabi, "fundWithAuthorization", [jobId, terms.budget, a.msg.validAfter, a.msg.validBefore, a.msg.nonce, a.v, a.r, a.s]), "bad auth sig");
    assert.equal((await read(T, Tabi, "jobs", [jobId]))[2], 0); // still Open
  });

  test("ERC-1271 smart wallets can sign for a party", async () => {
    const wal = await deploy("wallet", abis.wallet, [providerAcc.address]);
    const { terms, description } = await makeTerms({ provider: wal });
    const cs = await sign(clientAcc, terms);
    const ps = await sign(providerAcc, terms); // wallet owner signs the digest
    await send(relayerAcc, T, Tabi, "createTreaty", [terms, description, cs, ps]);
    const wrong = await sign(relayerAcc, { ...terms, nonce: terms.nonce });
    const t2 = await makeTerms({ provider: wal });
    await expectRevert(send(relayerAcc, T, Tabi, "createTreaty", [t2.terms, t2.description, await sign(clientAcc, t2.terms), wrong]), "BadSignature");
  });
});

describe("rejection, refund and expiry", () => {
  test("evaluator rejects a submitted job: client is refunded in full, no fee", async () => {
    const { terms, jobId } = await createTreaty();
    await fundByApproval(jobId, terms.budget);
    await send(providerAcc, T, Tabi, "submit", [jobId, keccak256(stringToHex("bad"))]);
    const c0 = await bal(clientAcc.address);
    await expectRevert(send(clientAcc, T, Tabi, "reject", [jobId, zeroHash]), "Unauthorized");
    await send(evaluatorAcc, T, Tabi, "reject", [jobId, keccak256(stringToHex("failed schema"))]);
    assert.equal(await bal(clientAcc.address) - c0, terms.budget);
    assert.equal(await bal(T) >= 0n, true);
  });

  test("client can reject while Open; evaluator cannot", async () => {
    const { jobId } = await createTreaty();
    await expectRevert(send(evaluatorAcc, T, Tabi, "reject", [jobId, zeroHash]), "Unauthorized");
    await send(clientAcc, T, Tabi, "reject", [jobId, zeroHash]);
    assert.equal((await read(T, Tabi, "jobs", [jobId]))[2], 4); // Rejected
  });

  test("claimRefund: not before expiry, then anyone can trigger it", async () => {
    const { terms, jobId } = await createTreaty({ expiredAt: (await now()) + 1000n });
    await fundByApproval(jobId, terms.budget);
    await expectRevert(send(relayerAcc, T, Tabi, "claimRefund", [jobId]), "NotExpired");
    await warp(1100);
    const c0 = await bal(clientAcc.address);
    await send(relayerAcc, T, Tabi, "claimRefund", [jobId]);
    assert.equal(await bal(clientAcc.address) - c0, terms.budget);
    assert.equal((await read(T, Tabi, "jobs", [jobId]))[2], 5); // Expired
    await expectRevert(send(relayerAcc, T, Tabi, "claimRefund", [jobId]), "BadState");
  });

  test("provider cannot submit after expiry; evaluator cannot complete twice", async () => {
    const { terms, jobId } = await createTreaty({ expiredAt: (await now()) + 1000n });
    await fundByApproval(jobId, terms.budget);
    await warp(1100);
    await expectRevert(send(providerAcc, T, Tabi, "submit", [jobId, zeroHash]), "Expired");
    const b = await createTreaty();
    await fundByApproval(b.jobId, b.terms.budget);
    await send(providerAcc, T, Tabi, "submit", [b.jobId, zeroHash]);
    await send(evaluatorAcc, T, Tabi, "complete", [b.jobId, zeroHash]);
    await expectRevert(send(evaluatorAcc, T, Tabi, "complete", [b.jobId, zeroHash]), "BadState");
  });

  test("only the provider submits; only the evaluator completes", async () => {
    const { terms, jobId } = await createTreaty();
    await fundByApproval(jobId, terms.budget);
    await expectRevert(send(clientAcc, T, Tabi, "submit", [jobId, zeroHash]), "Unauthorized");
    await send(providerAcc, T, Tabi, "submit", [jobId, zeroHash]);
    await expectRevert(send(clientAcc, T, Tabi, "complete", [jobId, zeroHash]), "Unauthorized");
    await expectRevert(send(providerAcc, T, Tabi, "complete", [jobId, zeroHash]), "Unauthorized");
  });
});

describe("review window protects a silent-evaluator case", () => {
  test("release is refused before the window, works after, and refund is blocked", async () => {
    const { terms, jobId } = await createTreaty({ reviewWindow: 3600n, expiredAt: (await now()) + 2n * DAY });
    await fundByApproval(jobId, terms.budget);
    await send(providerAcc, T, Tabi, "submit", [jobId, keccak256(stringToHex("done"))]);
    await expectRevert(send(relayerAcc, T, Tabi, "release", [jobId]), "NotExpired");
    await warp(3 * 24 * 3600); // past both the window and the expiry
    await expectRevert(send(relayerAcc, T, Tabi, "claimRefund", [jobId]), "BadState");
    const p0 = await bal(providerAcc.address);
    await send(relayerAcc, T, Tabi, "release", [jobId]);
    assert.equal(await bal(providerAcc.address) - p0, terms.budget - terms.budget * 100n / 10000n);
  });

  test("the evaluator can still reject inside the window", async () => {
    const { terms, jobId } = await createTreaty({ reviewWindow: 3600n });
    await fundByApproval(jobId, terms.budget);
    await send(providerAcc, T, Tabi, "submit", [jobId, zeroHash]);
    const c0 = await bal(clientAcc.address);
    await send(evaluatorAcc, T, Tabi, "reject", [jobId, zeroHash]);
    assert.equal(await bal(clientAcc.address) - c0, terms.budget);
    await warp(4000);
    await expectRevert(send(relayerAcc, T, Tabi, "release", [jobId]), "BadState");
  });

  test("release is unavailable when no window was agreed", async () => {
    const { terms, jobId } = await createTreaty({ reviewWindow: 0n });
    await fundByApproval(jobId, terms.budget);
    await send(providerAcc, T, Tabi, "submit", [jobId, zeroHash]);
    await warp(10 * 24 * 3600);
    await expectRevert(send(relayerAcc, T, Tabi, "release", [jobId]), "NotExpired");
  });

  test("a review window above the maximum is refused", async () => {
    await expectRevert(createTreaty({ reviewWindow: 15n * DAY }), "BadParams");
  });
});

describe("reputation registry failures never block settlement", () => {
  for (const [mode, label] of [[1, "reverts"], [2, "burns all gas"]]) {
    test(`registry that ${label}`, async () => {
      await send(relayerAcc, idReg, abis.id.abi, "register", [providerAcc.address]);
      const pid = (await read(idReg, abis.id.abi, "next")) - 1n;
      await send(relayerAcc, repReg, abis.rep.abi, "setMode", [mode]);
      try {
        const { terms, jobId } = await createTreaty({ providerAgentId: pid });
        await fundByApproval(jobId, terms.budget);
        await send(providerAcc, T, Tabi, "submit", [jobId, zeroHash]);
        const p0 = await bal(providerAcc.address);
        await send(evaluatorAcc, T, Tabi, "complete", [jobId, zeroHash]);
        assert.equal(await bal(providerAcc.address) - p0, terms.budget - terms.budget * 100n / 10000n);
      } finally {
        await send(relayerAcc, repReg, abis.rep.abi, "setMode", [0]);
      }
    });
  }
});

describe("deployment limits", () => {
  test("constructor refuses a fee above the maximum and a zero treasury", async () => {
    const bad = (args) => deploy("x", abis.treaty, args);
    await assert.rejects(bad([token, 301, treasuryAcc.address, CAP, idReg, repReg, ""]));
    await assert.rejects(bad([token, 100, zeroAddress, CAP, idReg, repReg, ""]));
    await assert.rejects(bad([token, 100, treasuryAcc.address, 0n, idReg, repReg, ""]));
  });

  test("immutables are readable and there is no owner function", async () => {
    assert.equal(await read(T, Tabi, "feeBps"), FEE_BPS);
    assert.equal(await read(T, Tabi, "maxBudget"), CAP);
    assert.equal(getAddress(await read(T, Tabi, "treasury")), getAddress(treasuryAcc.address));
    const names = Tabi.filter((e) => e.type === "function").map((e) => e.name);
    for (const forbidden of ["owner", "transferOwnership", "setFee", "pause", "upgradeTo", "setTreasury"]) assert.ok(!names.includes(forbidden), forbidden);
  });
});

describe("solvency invariant", () => {
  test("escrow balance equals the sum of budgets of Funded and Submitted jobs", async () => {
    const n = await read(T, Tabi, "jobCount");
    let owed = 0n;
    for (let id = 1n; id <= n; id++) {
      const j = await read(T, Tabi, "jobs", [id]);
      if (j[2] === 1 || j[2] === 2) owed += j[7];
    }
    assert.equal(await bal(T), owed);
  });
});

