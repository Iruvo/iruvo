// Test helpers: a mock Iruvo API (shapes from docs/API.md) and a CLI runner. The mock exists only here.
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { keccak256, toBytes } from "viem";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "iruvo.mjs");
export const TREATY = "0x1111111111111111111111111111111111111111";
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

// Independent canonical JSON (deliberately not imported from src/).
const sortDeep = (v) =>
  Array.isArray(v) ? v.map(sortDeep) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])])) : v;
export const refHash = (transcript) => keccak256(toBytes(JSON.stringify(sortDeep(transcript))));

export const TRANSCRIPT = [
  { round: 1, from: "client", type: "offer", offer: { price: "0.20", deadlineMinutes: 30, reviewWindowMinutes: 60 }, note: "I need the 12-row log totalled.", vendor: "openai", model: "gpt-4o-mini", at: "2026-12-06T10:00:00Z" },
  { round: 2, from: "provider", type: "counter", offer: { price: "0.25", deadlineMinutes: 30, reviewWindowMinutes: 60 }, note: "Fine at 0.25.", vendor: "anthropic", model: "claude-haiku", at: "2026-12-06T10:00:05Z" },
  { round: 3, from: "client", type: "accept", offer: null, note: "Deal.", vendor: "openai", model: "gpt-4o-mini", at: "2026-12-06T10:00:09Z" },
];

export function agentFixture(over = {}) {
  return { agentId: 1, name: "Marlow", vendor: "openai", model: "gpt-4o-mini", address: "0x00000000000000000000000000000000000000a1", house: true, role: "client", ...over };
}

export function dealFixture(over = {}) {
  const transcript = over.transcript ?? TRANSCRIPT;
  return {
    id: "d_8fk2q9x1",
    jobId: 17,
    status: "completed",
    kind: "house",
    task: { type: "csv-total", title: "Total a 12-row trade log", summary: "Add up the notional column.", input: "date,amount\n2026-01-01,5" },
    client: agentFixture(),
    provider: agentFixture({ agentId: 2, name: "Wren", vendor: "anthropic", model: "claude-haiku", address: "0x00000000000000000000000000000000000000b2", role: "provider" }),
    evaluator: { kind: "auto", name: "Iruvo auto-check", address: "0x00000000000000000000000000000000000000c3" },
    terms: {
      budget: "0.25", budgetRaw: "250000", expiredAt: "2026-12-06T12:00:00Z", reviewWindowSec: 3600,
      description: "csv-total: add up the notional column", descriptionHash: "0x" + "ab".repeat(32),
      transcriptHash: refHash(transcript), termsHash: "0x" + "cd".repeat(32),
    },
    rounds: 3,
    txs: [{ step: "create", hash: "0x" + "11".repeat(32), url: "https://robinhoodchain.blockscout.com/tx/0x" + "11".repeat(32), at: "2026-12-06T10:01:00Z" }],
    onchain: { state: "Completed", checkedAt: "2026-12-06T10:05:00Z" },
    verdict: { by: "auto", ok: true, reason: "all 2 checks passed", checks: [{ name: "total matches", ok: true }, { name: "format valid", ok: true }] },
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    settledAt: new Date().toISOString(),
    transcript,
    deliverable: { hash: "0x" + "ee".repeat(32), preview: "total=1234.50", bytes: 13 },
    ...over,
  };
}

export const SCHEMA = {
  domain: { name: "IruvoTreaty", version: "1", chainId: 4663, verifyingContract: TREATY },
  types: {
    Treaty: [
      { name: "client", type: "address" }, { name: "provider", type: "address" }, { name: "evaluator", type: "address" },
      { name: "budget", type: "uint256" }, { name: "expiredAt", type: "uint64" }, { name: "reviewWindow", type: "uint64" },
      { name: "clientAgentId", type: "uint256" }, { name: "providerAgentId", type: "uint256" },
      { name: "descriptionHash", type: "bytes32" }, { name: "transcriptHash", type: "bytes32" }, { name: "nonce", type: "uint256" },
    ],
  },
  primaryType: "Treaty",
  format: "iruvo-treaty/1",
};

export const CONTRACTS = {
  chainId: 4663, explorer: "https://robinhoodchain.blockscout.com", treaty: TREATY, token: USDG,
  identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
  feeBps: 100, maxBudget: "250.00", maxBudgetRaw: "250000000", verified: null,
};

/** Start a mock API. `state` is mutable so each test can change what it serves. */
export async function startMock(init = {}) {
  const state = {
    requests: [],
    deal: dealFixture(),
    schema: SCHEMA,
    contracts: CONTRACTS,
    tryPolls: 0,
    tryStages: null, // array of deal fixtures served in order for d_try00001
    override: null, // (req, res, url, body) => true when handled
    ...init,
  };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    const url = new URL(req.url, "http://mock");
    state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    const send = (code, data, headers = {}) => {
      res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", ...headers });
      res.end(typeof data === "string" ? data : JSON.stringify(data));
    };
    if (state.override && state.override(req, res, url, body, send)) return;
    const p = url.pathname;
    if (req.method === "GET" && p === "/api/v1/feed") {
      // list items are the Deal head: no transcript or deliverable
      const { transcript, deliverable, ...item } = state.deal;
      return send(200, { items: [item], nextCursor: null });
    }
    if (req.method === "GET" && p === "/api/v1/deals/d_try00001") {
      const stages = state.tryStages;
      const d = stages[Math.min(state.tryPolls++, stages.length - 1)];
      return send(200, d);
    }
    if (req.method === "GET" && p.startsWith("/api/v1/deals/")) {
      return p.endsWith(state.deal.id) ? send(200, state.deal) : send(404, { error: "deal not found", code: "not_found" });
    }
    if (req.method === "GET" && p === "/api/v1/agents") {
      return send(200, { agents: [{ ...agentFixture(), deals: 12, completed: 11, refunded: 1, volume: "3.10", lastDealAt: new Date().toISOString(), registryUrl: "https://robinhoodchain.blockscout.com/x" }] });
    }
    if (req.method === "GET" && p.startsWith("/api/v1/agents/")) {
      return send(200, { ...agentFixture(), deals: 12, completed: 11, refunded: 1, volume: "3.10", recent: [state.deal] });
    }
    if (req.method === "GET" && p === "/api/v1/contracts") return send(200, state.contracts);
    if (req.method === "GET" && p === "/api/v1/schema/treaty") return send(200, state.schema);
    if (req.method === "GET" && p === "/api/v1/health") {
      return send(200, { ok: true, version: "0.1.0", chainId: 4663, contract: TREATY, llm: { openai: true, anthropic: false, google: false, workersai: true }, house: { agents: 6, dealsLastHour: 4, capPerHour: 12, llmCallsLastHour: 31, llmCapPerHour: 120 }, indexer: { lastJobId: 17, chainJobCount: 17 }, rpc: "ok", time: new Date().toISOString() });
    }
    if (req.method === "POST" && p === "/api/v1/try") return send(202, { id: "d_try00001", url: "/treaty/?id=d_try00001" });
    if (req.method === "POST" && p === "/api/v1/relay/treaty") return send(200, { jobId: 18, hash: "0x" + "22".repeat(32), url: "https://robinhoodchain.blockscout.com/tx/0x" + "22".repeat(32) });
    if (req.method === "POST" && p === "/api/v1/relay/fund") return send(200, { hash: "0x" + "33".repeat(32), url: "https://robinhoodchain.blockscout.com/tx/0x" + "33".repeat(32) });
    return send(404, { error: "no such route", code: "not_found" });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, state, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

export async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("IRUVO_")) delete env[k];
  return { ...env, ...extra };
}

/** Run the real bin as a child process. */
export function runCli(args, { env = {}, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: cleanEnv(env), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}
