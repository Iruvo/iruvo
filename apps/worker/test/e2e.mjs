// End-to-end: local hardhat chain (id 4663) + the real contract + the real Worker code with a scripted LLM.
//   cd ../contracts && node build.mjs && cd ../apps/worker && node --test test/e2e.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createPublicClient, createWalletClient, createTestClient, http, defineChain, parseUnits, decodeAbiParameters, encodeAbiParameters, hexToBigInt, hexToNumber, getAddress } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import worker, { makeCtx } from "../src/index.js";
import { makeEnv } from "../dev-server.mjs";
import { createDeal, runDeal, stepDeal, janitor, getRow, transcript, dealToApi } from "../src/deals.js";
import { spawnHouseDeal, indexExternal, tick } from "../src/house.js";
import { houseAgents } from "../src/agents.js";
import { hashJson, hashText } from "../src/util.js";
import { parseMove, reservations } from "../src/negotiate.js";
import { makeTask, evaluate } from "../src/tasks.js";
import { llm, script } from "./mock-llm.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS = path.join(HERE, "..", "..", "..", "contracts");
const PORT = 8547;
const RPC = `http://127.0.0.1:${PORT}`;
const MNEMONIC = "test test test test test test test test test test test junk"; // hardhat default, test only
const art = (p) => JSON.parse(fs.readFileSync(path.join(CONTRACTS, "build", p), "utf8"));
const USDG = (n) => parseUnits(String(n), 6);

const chainDef = defineChain({ id: 4663, name: "local", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain: chainDef, transport: http(RPC) });
const testc = createTestClient({ chain: chainDef, transport: http(RPC), mode: "hardhat" });
const deployer = mnemonicToAccount(MNEMONIC, { addressIndex: 19 });
const treasury = mnemonicToAccount(MNEMONIC, { addressIndex: 18 });
const wallet = (account) => createWalletClient({ account, chain: chainDef, transport: http(RPC) });

let node, env, ctx, token, abis = {};

async function deploy(a, args = []) {
  const hash = await wallet(deployer).deployContract({ abi: a.abi, bytecode: a.bytecode, args });
  return (await pub.waitForTransactionReceipt({ hash })).contractAddress;
}
const send = async (account, address, abi, functionName, args = []) => pub.waitForTransactionReceipt({ hash: await wallet(account).writeContract({ address, abi, functionName, args }) });
const bal = (a) => pub.readContract({ address: token, abi: abis.token.abi, functionName: "balanceOf", args: [a] });

before(async () => {
  node = spawn(process.execPath, [path.join(CONTRACTS, "node_modules", "hardhat", "internal", "cli", "bootstrap.js"), "node", "--port", String(PORT), "--hostname", "127.0.0.1"], { cwd: CONTRACTS, stdio: "ignore" });
  for (let i = 0; ; i++) { try { await pub.getChainId(); break; } catch { if (i > 80) throw new Error("no node"); await new Promise((r) => setTimeout(r, 250)); } }
  abis.token = art("mocks/MockUSDG.json"); abis.id = art("mocks/MockIdentity.json"); abis.rep = art("mocks/MockReputation.json"); abis.treaty = art("IruvoTreaty.json");
  token = await deploy(abis.token);
  const idReg = await deploy(abis.id), repReg = await deploy(abis.rep);
  const T = await deploy(abis.treaty, [token, 100, treasury.address, USDG(250), idReg, repReg, "https://iruvo.test/treaty/"]);
  const roster = Array.from({ length: 6 }, (_, i) => mnemonicToAccount(MNEMONIC, { addressIndex: i }));
  const ids = {};
  for (let i = 1; i <= 4; i++) {
    await send(deployer, idReg, abis.id.abi, "register", [roster[i].address]);
    ids[i] = i;
    await send(deployer, token, abis.token.abi, "mint", [roster[i].address, USDG(50)]);
  }
  env = makeEnv({
    HOUSE_MNEMONIC: MNEMONIC, RH_RPC_URL: RPC, TREATY_ADDRESS: T, TOKEN_ADDRESS: token, IDENTITY_ADDRESS: idReg, REPUTATION_ADDRESS: repReg,
    HOUSE_AGENT_IDS: JSON.stringify(ids), HOUSE_ENABLED: "1", FEE_BPS: "100",
    OPENAI_API_KEY: "test", ANTHROPIC_API_KEY: "test", GEMINI_API_KEY: "test", __llm: llm,
    CAP_DEALS_PER_HOUR: "100", CAP_LLM_PER_HOUR: "5000", CAP_ACTIVE: "50", CAP_TRY_PER_IP_DAY: "3", CAP_TRY_PER_DAY: "10",
  });
  ctx = makeCtx(env, { waitUntil: (p) => p.catch(() => {}) });
  ctx.supplyFixture = { token, chainId: 4663, totalSupplyHex: encodeAbiParameters([{ type: "uint256" }], [1234567890123456n]), decimalsHex: encodeAbiParameters([{ type: "uint8" }], [6]), nameHex: encodeAbiParameters([{ type: "string" }], ["Global Dollar"]) };
});
after(() => node?.kill());

const agent = (i) => houseAgents(env, ctx.chain).find((a) => a.idx === i);
async function fullDeal(taskType, ci = 1, pi = 2, custom) {
  const id = await createDeal(env, ctx, { kind: "house", taskType, custom, client: agent(ci), provider: agent(pi) });
  return runDeal(env, ctx, id, 60_000);
}
const get = async (p, init) => worker.fetch(new Request(`http://x${p}`, init), env, { waitUntil: (q) => q.catch(() => {}) });
async function waitTerminal(id) { let d; for (let i = 0; i < 120; i++) { d = await (await get(`/api/v1/deals/${id}`)).json(); if (["completed", "rejected", "failed", "refunded", "no_deal"].includes(d.status)) return d; await new Promise((x) => setTimeout(x, 500)); } return d; }
const post = (p, body, headers = {}) => get(p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("negotiation rails", () => {
  test("parseMove refuses out-of-range and out-of-reservation moves", async () => {
    const task = await makeTask("csv-total", { seed: "s" });
    const res = reservations(task, "s");
    const base = { role: "client", task, history: [], res };
    assert.throws(() => parseMove({ type: "offer", price: "9", deadlineMinutes: 20, reviewWindowMinutes: 15 }, base), /price must be/);
    assert.throws(() => parseMove({ type: "offer", price: String(res.clientMax + 0.04), deadlineMinutes: 20, reviewWindowMinutes: 15 }, { ...base, task: { ...task } }), /maximum price|price must be/);
    assert.throws(() => parseMove({ type: "accept" }, base), /first move/);
    assert.throws(() => parseMove({ type: "offer", price: "0.10", deadlineMinutes: 5, reviewWindowMinutes: 15 }, base), /deadlineMinutes/);
    const ok = parseMove("```json\n{\"type\":\"offer\",\"price\":\"0.10\",\"deadlineMinutes\":20,\"reviewWindowMinutes\":15,\"note\":\"hi\"}\n```", base);
    assert.equal(ok.offer.price, "0.10");
  });
});

describe("house deals, deterministic evaluator", () => {
  test("csv-total: negotiate -> sign -> fund -> deliver -> verify -> settle, with fee and transcript hash", async () => {
    const before = { p: await bal(agent(2).address), c: await bal(agent(1).address), t: await bal(treasury.address) };
    const row = await fullDeal("csv-total", 1, 2);
    assert.equal(row.status, "completed", row.fail_reason);
    const deal = await dealToApi(env, row, { detail: true });
    assert.equal(deal.txs.map((t) => t.step).join(","), "create,fund,submit,complete");
    assert.ok(deal.rounds >= 1 && deal.transcript.length >= 3);
    assert.equal(deal.transcript.at(-1).type, "accept");
    assert.equal(deal.terms.transcriptHash, hashJson(deal.transcript), "anyone can recompute the transcript hash from the API");
    assert.equal(deal.verdict.by, "auto");
    assert.equal(deal.onchain.state, "Completed");
    const budget = BigInt(deal.terms.budgetRaw), fee = (budget * 100n) / 10000n;
    assert.equal((await bal(agent(2).address)) - before.p, budget - fee);
    assert.equal(before.c - (await bal(agent(1).address)), budget);
    assert.equal((await bal(treasury.address)) - before.t, fee);
    assert.ok(Number(deal.terms.budget) <= 0.3);
  });

  test("address-dedupe and usdg-supply complete too", async () => {
    for (const type of ["address-dedupe", "usdg-supply"]) {
      const row = await fullDeal(type, 3, 4);
      assert.equal(row.status, "completed", `${type}: ${row.fail_reason}`);
    }
  });

  test("a wrong delivery is rejected and the client is refunded in full", async () => {
    script.sabotageVendor = "anthropic";
    const c0 = await bal(agent(1).address);
    const row = await fullDeal("csv-total", 1, 2);
    script.sabotageVendor = null;
    assert.equal(row.status, "rejected");
    assert.match(JSON.parse(row.verdict_json).reason, /total_notional|every row/);
    assert.equal(await bal(agent(1).address), c0);
  });

  test("an out-of-reservation move from a model is refused and retried, never executed", async () => {
    script.negotiationTrap = "client";
    const row = await fullDeal("csv-total", 1, 2);
    script.negotiationTrap = null;
    assert.equal(row.status, "completed", row.fail_reason);
    const tr = await transcript(env, row.id);
    const firstClient = tr.find((m) => m.from === "client");
    assert.ok(Number(firstClient.offer.price) < 0.3 && Number(firstClient.offer.price) < reservations(await makeTask("csv-total", { seed: row.task_seed }), row.task_seed).clientMax + 1e-9);
  });
});

describe("public API", () => {
  test("feed, deal detail, stats, agents, contracts, schema, health", async () => {
    const feed = await (await get("/api/v1/feed?limit=3")).json();
    assert.equal(feed.items.length, 3);
    assert.ok(feed.nextCursor);
    const page2 = await (await get(`/api/v1/feed?limit=3&cursor=${feed.nextCursor}`)).json();
    assert.ok(page2.items.length >= 1 && page2.items[0].id !== feed.items[0].id);
    const d = await (await get(`/api/v1/deals/${feed.items[0].id}`)).json();
    assert.ok(Array.isArray(d.transcript));
    assert.equal((await get("/api/v1/deals/d_nope")).status, 404);
    const st = await (await get("/api/v1/stats")).json();
    assert.ok(st.deals.completed >= 4 && st.houseShare === 1 && st.distinctOperators >= 4 && st.vendors.length >= 3);
    const ag = await (await get("/api/v1/agents")).json();
    assert.equal(ag.agents.length, 6);
    assert.ok(ag.agents.find((a) => a.name === "Marlow").deals >= 1);
    const one = await (await get(`/api/v1/agents/${ag.agents[1].address}`)).json();
    assert.ok(one.recent.length >= 1);
    const c = await (await get("/api/v1/contracts")).json();
    assert.equal(c.chainId, 4663); assert.equal(c.feeBps, 100); assert.equal(c.maxBudget, "250.00"); assert.equal(c.treaty, env.TREATY_ADDRESS);
    const s = await (await get("/api/v1/schema/treaty")).json();
    assert.equal(s.domain.name, "IruvoTreaty"); assert.equal(s.types.Treaty.length, 11);
    const h = await (await get("/api/v1/health")).json();
    assert.equal(h.ok, true); assert.equal(h.rpc, "ok"); assert.equal(h.llm.openai, true);
    assert.equal((await get("/agents/1.json")).status, 200);
    const reg = await (await get("/agents/1.json")).json();
    assert.equal(reg.name, "Marlow"); assert.equal(reg.registrations[0].agentId, 1);
    assert.match(await (await get("/llms.txt")).text(), /Iruvo/);
    assert.match(await (await get("/feed.xml")).text(), /<rss/);
  });

  test("POST /try: preset deal runs to completion, custom is judged by the LLM judge, limits apply", async () => {
    const r = await post("/api/v1/try", { preset: "address-dedupe" });
    assert.equal(r.status, 202);
    const { id } = await r.json();
    let d;
    for (let i = 0; i < 60; i++) { d = await (await get(`/api/v1/deals/${id}`)).json(); if (["completed", "rejected", "failed", "refunded", "no_deal"].includes(d.status)) break; await new Promise((x) => setTimeout(x, 500)); }
    assert.equal(d.status, "completed", d.failReason);
    assert.equal(d.kind, "try");

    const c = await post("/api/v1/try", { custom: "Write one sentence about why escrow matters." });
    assert.equal(c.status, 202);
    const cid = (await c.json()).id;
    const cd = await waitTerminal(cid);
    assert.equal(cd.status, "completed", cd.failReason);
    assert.equal(cd.verdict.by, "llm-judge");

    assert.equal((await post("/api/v1/try", { preset: "nope" })).status, 400);
    assert.equal((await post("/api/v1/try", { custom: "x" })).status, 400);
    await post("/api/v1/try", { preset: "csv-total" }); // third from this IP
    assert.equal((await post("/api/v1/try", { preset: "csv-total" })).status, 429);
  });

  test("MCP: tools/list, get_contracts, search_feed, unknown tool", async () => {
    const rpc = async (method, params, id = 1) => (await (await post("/mcp", { jsonrpc: "2.0", id, method, params })).json());
    assert.equal((await rpc("initialize", {})).result.serverInfo.name, "iruvo");
    assert.equal((await rpc("tools/list")).result.tools.length, 6);
    const c = await rpc("tools/call", { name: "get_contracts", arguments: {} });
    assert.equal(JSON.parse(c.result.content[0].text).chainId, 4663);
    const f = await rpc("tools/call", { name: "search_feed", arguments: { limit: 2 } });
    assert.equal(JSON.parse(f.result.content[0].text).items.length, 2);
    assert.ok((await rpc("tools/call", { name: "nope", arguments: {} })).error);
    assert.equal((await post("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  });
});

describe("relay + external indexer", () => {
  test("anyone can relay a signed treaty and a gasless funding; the feed shows it as external", async () => {
    const A = privateKeyToAccount("0x" + "11".repeat(32)), B = privateKeyToAccount("0x" + "22".repeat(32)), E = privateKeyToAccount("0x" + "33".repeat(32));
    await send(deployer, token, abis.token.abi, "mint", [A.address, USDG(20)]);
    const schema = await (await get("/api/v1/schema/treaty")).json();
    const description = "external: summarise 3 docs";
    const now = (await pub.getBlock()).timestamp;
    const terms = { client: A.address, provider: B.address, evaluator: E.address, budget: USDG(2), expiredAt: now + 7200n, reviewWindow: 0n, clientAgentId: 0n, providerAgentId: 0n, descriptionHash: hashText(description), transcriptHash: hashJson([]), nonce: 77n };
    const types = { Treaty: schema.types.Treaty };
    const domain = { ...schema.domain };
    const clientSig = await A.signTypedData({ domain, types, primaryType: "Treaty", message: terms });
    const providerSig = await B.signTypedData({ domain, types, primaryType: "Treaty", message: terms });
    const wire = Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));

    const bad = await post("/api/v1/relay/treaty", { terms: wire, description, clientSig: providerSig, providerSig });
    assert.equal(bad.status, 400);
    const tooBig = await post("/api/v1/relay/treaty", { terms: { ...wire, budget: USDG(50).toString() }, description, clientSig, providerSig });
    assert.equal(tooBig.status, 429);

    const ok = await post("/api/v1/relay/treaty", { terms: wire, description, clientSig, providerSig });
    assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
    const { jobId } = await ok.json();

    const nonce = "0x" + "ab".repeat(32);
    const auth = { from: A.address, to: env.TREATY_ADDRESS, value: terms.budget, validAfter: 0n, validBefore: now + 3600n, nonce };
    const sig = await A.signTypedData({ domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: token }, types: { ReceiveWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] }, primaryType: "ReceiveWithAuthorization", message: auth });
    const v = parseInt(sig.slice(130, 132), 16);
    const fund = await post("/api/v1/relay/fund", { jobId, authorization: { validAfter: "0", validBefore: auth.validBefore.toString(), nonce, v, r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}` } });
    assert.equal(fund.status, 200, JSON.stringify(await fund.clone().json()));
    assert.equal((await post("/api/v1/relay/fund", { jobId, authorization: { validBefore: "1", nonce, v, r: `0x${sig.slice(2, 66)}`, s: `0x${sig.slice(66, 130)}` } })).status, 400);

    await indexExternal(env, ctx);
    const feed = await (await get("/api/v1/feed?kind=external")).json();
    const ext = feed.items.find((d) => d.jobId === jobId);
    assert.ok(ext, "external deal is indexed");
    assert.equal(ext.status, "funded");
    assert.equal(ext.client.house, false);
    assert.equal(ext.terms.budget, "2.00");
  });
});

describe("failure handling (these warp the chain clock, keep them last)", () => {
  test("provider outage: nothing is delivered, the janitor refunds after expiry", async () => {
    script.failWorkVendor = "google";
    const c0 = await bal(agent(1).address);
    const id = await createDeal(env, ctx, { kind: "house", taskType: "csv-total", client: agent(1), provider: agent(3) });
    let row = await runDeal(env, ctx, id, 20_000);
    assert.equal(row.status, "funded");
    assert.match(row.fail_reason, /could not deliver/);
    assert.ok((await bal(agent(1).address)) < c0, "escrow is locked");
    await testc.increaseTime({ seconds: 3600 }); await testc.mine({ blocks: 1 });
    const done = await janitor(env, ctx);
    script.failWorkVendor = null;
    assert.ok(done.some((d) => d.id === id && d.did === "refunded"));
    row = await getRow(env, id);
    assert.equal(row.status, "refunded");
    assert.equal(await bal(agent(1).address), c0, "client got everything back");
  });

  test("silent evaluator: after the review window the escrow is released to the provider", async () => {
    script.judgeDown = true;
    const id = await createDeal(env, ctx, { kind: "house", taskType: "custom", custom: "Name one colour of the sky at noon.", client: agent(2), provider: agent(4) });
    let row = await runDeal(env, ctx, id, 30_000);
    assert.equal(row.status, "submitted");
    assert.match(row.fail_reason, /evaluation error/);
    await testc.increaseTime({ seconds: 3600 }); await testc.mine({ blocks: 1 });
    const done = await janitor(env, ctx);
    script.judgeDown = false;
    assert.ok(done.some((d) => d.id === id && d.did === "released"));
    row = await getRow(env, id);
    assert.equal(row.status, "completed");
    assert.equal(JSON.parse(row.verdict_json).by, "window");
  });

  test("tick() spawns a house deal when enabled and respects the pause switch", async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO state (key,value,updated_at) VALUES ('house_paused','test',1)").bind().run();
    const r = await spawnHouseDeal(env, ctx, { force: true });
    assert.match(r.skipped, /paused/);
    await post("/api/v1/admin/resume", {}, { authorization: "Bearer dev-admin" });
    assert.equal((await post("/api/v1/admin/resume", {})).status, 401);
    const t = await tick(env, makeCtx(env, { waitUntil() {} }));
    assert.ok(t.spawned.id || t.spawned.skipped, JSON.stringify(t));
  });
});
