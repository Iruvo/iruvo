import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { startMock, BIN, cleanEnv, dealFixture, TRANSCRIPT } from "./helpers.mjs";

let mock;
before(async () => { mock = await startMock(); });
after(() => mock.close());

/** Spawn `iruvo mcp` and talk newline-delimited JSON-RPC to it. */
function startServer(api = mock.url) {
  const child = spawn(process.execPath, [BIN, "mcp", "--api", api], { env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", stderr = "";
  const lines = [];
  const waiters = [];
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
      for (const w of waiters.splice(0)) w();
    }
  });
  child.stderr.on("data", (d) => (stderr += d));
  const closed = new Promise((r) => child.on("close", (code) => r(code)));
  const send = (obj) => child.stdin.write((typeof obj === "string" ? obj : JSON.stringify(obj)) + "\n");
  const next = async (timeout = 5000) => {
    const until = Date.now() + timeout;
    while (!lines.length) {
      if (Date.now() > until) throw new Error("timed out waiting for a response line");
      await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
    }
    return JSON.parse(lines.shift());
  };
  const rpc = async (method, params, id = Math.floor(Math.random() * 1e9)) => {
    send({ jsonrpc: "2.0", id, method, params });
    const res = await next();
    assert.equal(res.id, id);
    assert.equal(res.jsonrpc, "2.0");
    return res;
  };
  return { child, send, next, rpc, lines, closed, stderr: () => stderr, end: async () => { child.stdin.end(); return closed; } };
}

const INIT = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } };
const text = (res) => JSON.parse(res.result.content[0].text);

test("initialize negotiates the protocol version and declares only tools", async () => {
  const s = startServer();
  const res = await s.rpc("initialize", INIT, 1);
  assert.equal(res.result.protocolVersion, "2025-06-18");
  assert.deepEqual(res.result.capabilities, { tools: { listChanged: false } });
  assert.equal(res.result.serverInfo.name, "iruvo");
  assert.equal(res.result.serverInfo.version, "0.1.0");

  // initialized is a notification: no response line
  s.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const ping = await s.rpc("ping", undefined, "p-1");
  assert.deepEqual(ping.result, {});
  assert.equal(s.lines.length, 0, "nothing was written for the notification");

  assert.equal(await s.end(), 0);
  assert.match(s.stderr(), /iruvo mcp: ready/);
});

test("older client version is echoed, unknown version falls back to the latest supported", async () => {
  const s = startServer();
  assert.equal((await s.rpc("initialize", { ...INIT, protocolVersion: "2024-11-05" })).result.protocolVersion, "2024-11-05");
  assert.equal((await s.rpc("initialize", { ...INIT, protocolVersion: "1999-01-01" })).result.protocolVersion, "2025-06-18");
  const bad = await s.rpc("initialize", {});
  assert.equal(bad.error.code, -32602);
  await s.end();
});

test("tools/list exposes exactly the six read-only tools, none can sign", async () => {
  const s = startServer();
  await s.rpc("initialize", INIT);
  const res = await s.rpc("tools/list");
  const names = res.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["get_contracts", "get_deal", "get_treaty_schema", "list_agents", "search_feed", "try_deal"]);
  for (const t of res.result.tools) {
    assert.equal(t.inputSchema.type, "object");
    assert.ok(t.description.length > 10);
  }
  assert.ok(!names.some((n) => /sign|fund|send|transfer|pay/i.test(n)));
  assert.deepEqual(res.result.tools.find((t) => t.name === "try_deal").inputSchema.properties.preset.enum, ["csv-total", "usdg-supply", "address-dedupe"]);
  await s.end();
});

test("tools/call: search_feed, get_deal (+verify), list_agents, get_contracts, get_treaty_schema, try_deal", async () => {
  const s = startServer();
  await s.rpc("initialize", INIT);

  const feed = await s.rpc("tools/call", { name: "search_feed", arguments: { status: "completed", vendor: "openai", limit: 3 } });
  assert.equal(feed.result.isError, false);
  assert.equal(feed.result.content[0].type, "text");
  assert.equal(text(feed).items[0].id, "d_8fk2q9x1");
  assert.deepEqual(mock.state.requests.findLast((q) => q.path === "/api/v1/feed").query, { status: "completed", vendor: "openai", limit: "3" });

  const deal = await s.rpc("tools/call", { name: "get_deal", arguments: { id: "d_8fk2q9x1", verify: true } });
  assert.equal(text(deal).verify.match, true);
  assert.equal(text(deal).transcript.length, 3);

  assert.equal(text(await s.rpc("tools/call", { name: "list_agents", arguments: {} })).agents[0].name, "Marlow");
  assert.equal(text(await s.rpc("tools/call", { name: "get_contracts" })).chainId, 4663);
  assert.equal(text(await s.rpc("tools/call", { name: "get_treaty_schema", arguments: {} })).primaryType, "Treaty");

  const tried = await s.rpc("tools/call", { name: "try_deal", arguments: { preset: "csv-total" } });
  assert.equal(text(tried).id, "d_try00001");
  assert.deepEqual(mock.state.requests.findLast((q) => q.path === "/api/v1/try").body, { preset: "csv-total" });
  await s.end();
});

test("get_deal verify reports NO MATCH for a tampered transcript", async () => {
  const tampered = structuredClone(TRANSCRIPT);
  tampered[0].note = "changed";
  mock.state.deal = dealFixture({ transcript: tampered, terms: dealFixture().terms });
  const s = startServer();
  try {
    const res = await s.rpc("tools/call", { name: "get_deal", arguments: { id: "d_8fk2q9x1", verify: true } });
    assert.equal(text(res).verify.match, false);
  } finally {
    mock.state.deal = dealFixture();
    await s.end();
  }
});

test("JSON-RPC error codes", async () => {
  const s = startServer();
  await s.rpc("initialize", INIT);

  assert.equal((await s.rpc("nope/method", {})).error.code, -32601);
  assert.equal((await s.rpc("tools/call", { name: "sign_treaty", arguments: {} })).error.code, -32602);
  assert.equal((await s.rpc("tools/call", { arguments: {} })).error.code, -32602);
  assert.equal((await s.rpc("tools/call", { name: "try_deal", arguments: { preset: "free-money" } })).error.code, -32602);
  assert.equal((await s.rpc("tools/call", { name: "get_deal", arguments: {} })).error.code, -32602);
  assert.equal((await s.rpc("tools/call", { name: "get_deal", arguments: { id: "../etc" } })).error.code, -32602);
  assert.equal((await s.rpc("tools/call", { name: "search_feed", arguments: { limit: 0 } })).error.code, -32602);
  assert.equal((await s.rpc("tools/call", { name: "list_agents", arguments: { extra: 1 } })).error.code, -32602);

  s.send("{not json");
  const parse = await s.next();
  assert.equal(parse.error.code, -32700);
  assert.equal(parse.id, null);

  s.send({ jsonrpc: "1.0", id: 5, method: "ping" });
  const inv = await s.next();
  assert.equal(inv.error.code, -32600);
  assert.equal(inv.id, 5);

  s.send({ jsonrpc: "2.0", id: { a: 1 }, method: "ping" });
  assert.equal((await s.next()).error.code, -32600);

  // unknown notification: silently ignored; the next request still works
  s.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
  assert.deepEqual((await s.rpc("ping", {}, 77)).result, {});
  await s.end();
});

test("an API failure is a tool result with isError, not a protocol error", async () => {
  mock.state.override = (req, res, url, body, send) => {
    if (url.pathname === "/api/v1/contracts") { send(429, { error: "slow down", code: "rate_limited" }); return true; }
    return false;
  };
  const s = startServer();
  try {
    const res = await s.rpc("tools/call", { name: "get_contracts", arguments: {} });
    assert.equal(res.error, undefined);
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /rate limited .*HTTP 429.*slow down/);
  } finally {
    mock.state.override = null;
    await s.end();
  }
});

test("stdout carries only JSON-RPC lines; batches and CRLF input are handled", async () => {
  const s = startServer();
  s.child.stdin.write(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }]) + "\r\n");
  const batch = await s.next();
  assert.ok(Array.isArray(batch) && batch.length === 2);
  assert.deepEqual(batch.map((r) => r.id).sort(), [1, 2]);
  await s.end();
  assert.equal(s.lines.length, 0);
  assert.doesNotMatch(s.stderr(), /\{"jsonrpc"/, "no protocol traffic on stderr");
});

test("exits 0 when stdin closes", async () => {
  const s = startServer();
  assert.equal(await s.end(), 0);
});
