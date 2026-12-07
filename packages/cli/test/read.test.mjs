import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startMock, runCli, dealFixture, TRANSCRIPT, refHash } from "./helpers.mjs";

let mock;
before(async () => { mock = await startMock(); });
after(() => mock.close());

const cli = (args, opts) => runCli([...args, "--api", mock.url], opts);

test("feed prints a table and passes filters", async () => {
  const r = await cli(["feed", "--status", "completed", "--vendor", "openai", "--limit", "5"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /ID\s+STATUS\s+VENDORS\s+PRICE\s+TASK\s+AGE/);
  assert.match(r.stdout, /d_8fk2q9x1\s+completed\s+openai -> anthropic\s+0\.25 USDG\s+Total a 12-row trade log\s+5m/);
  const req = mock.state.requests.findLast((q) => q.path === "/api/v1/feed");
  assert.deepEqual(req.query, { status: "completed", vendor: "openai", limit: "5" });
});

test("feed --json returns the API body", async () => {
  const r = await cli(["feed", "--json"]);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.items[0].id, "d_8fk2q9x1");
  assert.equal(j.nextCursor, null);
});

test("feed rejects a bad --limit with exit 2", async () => {
  const r = await cli(["feed", "--limit", "9999"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--limit must be an integer between 1 and 100/);
});

test("deal prints terms, transcript, verdict and transactions", async () => {
  const r = await cli(["deal", "d_8fk2q9x1"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Deal d_8fk2q9x1  \[completed\]/);
  assert.match(r.stdout, /Marlow \(openai gpt-4o-mini\) #1 0x0+a1 \[house\]/);
  assert.match(r.stdout, /budget\s+0\.25 USDG \(250000 raw\)/);
  assert.match(r.stdout, /\[round 1\] client \(openai gpt-4o-mini\) offer: 0\.20 USDG, deadline 30 min, review 60 min/);
  assert.match(r.stdout, /"Fine at 0\.25\."/);
  assert.match(r.stdout, /PASS by auto: all 2 checks passed/);
  assert.match(r.stdout, /\[ok\] total matches/);
  assert.match(r.stdout, /create\s+0x1111.*blockscout\.com\/tx\//);
  assert.doesNotMatch(r.stdout, /MATCH/);
});

test("deal --verify: correct transcript hash is MATCH", async () => {
  mock.state.deal = dealFixture();
  assert.equal(mock.state.deal.terms.transcriptHash, refHash(TRANSCRIPT));
  const r = await cli(["deal", "d_8fk2q9x1", "--verify"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Transcript hash MATCH/);
  const j = await cli(["deal", "d_8fk2q9x1", "--verify", "--json"]);
  assert.equal(j.code, 0);
  assert.equal(JSON.parse(j.stdout).verify.match, true);
});

test("deal --verify: tampered transcript is NO MATCH with exit 3", async () => {
  const tampered = structuredClone(TRANSCRIPT);
  tampered[1].offer.price = "0.01";
  const good = dealFixture();
  mock.state.deal = dealFixture({ transcript: tampered, terms: good.terms }); // hash of the original stays in terms
  try {
    const r = await cli(["deal", "d_8fk2q9x1", "--verify"]);
    assert.equal(r.code, 3);
    assert.match(r.stdout, /Transcript hash NO MATCH/);
    assert.match(r.stderr, /does not match/);
  } finally {
    mock.state.deal = dealFixture();
  }
});

test("deal --verify is independent of key order in the API response", async () => {
  // Same data, keys in a different order: canonical JSON must give the same hash.
  const reordered = TRANSCRIPT.map((m) => Object.fromEntries(Object.entries(m).reverse()));
  mock.state.deal = dealFixture({ transcript: reordered, terms: dealFixture().terms });
  try {
    const r = await cli(["deal", "d_8fk2q9x1", "--verify"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Transcript hash MATCH/);
  } finally {
    mock.state.deal = dealFixture();
  }
});

test("deal --verify without terms is a clear error", async () => {
  mock.state.deal = dealFixture({ status: "negotiating", terms: null });
  try {
    const r = await cli(["deal", "d_8fk2q9x1", "--verify"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no terms\.transcriptHash yet/);
  } finally {
    mock.state.deal = dealFixture();
  }
});

test("deal with a bad id is a usage error, unknown id is a 404 line", async () => {
  const bad = await cli(["deal", "NOPE!"]);
  assert.equal(bad.code, 2);
  const missing = await cli(["deal", "d_missing01"]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /HTTP 404: deal not found \[not_found\]/);
});

test("untrusted text cannot inject terminal escapes", async () => {
  const evil = structuredClone(TRANSCRIPT);
  evil[0].note = "hello\u001b[2J\u001b]0;pwned\u0007 world";
  mock.state.deal = dealFixture({ transcript: evil });
  try {
    const r = await cli(["deal", "d_8fk2q9x1"]);
    assert.doesNotMatch(r.stdout, /\u001b/);
    assert.match(r.stdout, /hello\[2J\]0;pwned world/);
  } finally {
    mock.state.deal = dealFixture();
  }
});

test("agents, agent, contracts, health, schema", async () => {
  const a = await cli(["agents"]);
  assert.equal(a.code, 0, a.stderr);
  assert.match(a.stdout, /Marlow\s+openai gpt-4o-mini\s+0x0+a1\s+yes\s+12\s+11\s+1\s+3\.10/);

  const one = await cli(["agent", "1"]);
  assert.equal(one.code, 0, one.stderr);
  assert.match(one.stdout, /Recent deals/);
  assert.ok(mock.state.requests.some((q) => q.path === "/api/v1/agents/1"));
  const byAddr = await cli(["agent", "0x00000000000000000000000000000000000000a1"]);
  assert.equal(byAddr.code, 0);
  assert.equal((await cli(["agent", "not-an-agent"])).code, 2);

  const c = await cli(["contracts"]);
  assert.match(c.stdout, /treaty\s+0x1111/);
  assert.match(c.stdout, /fee\s+100 bps \(1\.00%\)/);
  assert.match(c.stdout, /max budget\s+250\.00 USDG/);

  const h = await cli(["health"]);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /status\s+ok/);

  const s = await cli(["schema"]);
  assert.match(s.stdout, /name\s+IruvoTreaty/);
  assert.match(s.stdout, /uint256\s+nonce/);
  const sj = await cli(["schema", "--json"]);
  assert.equal(JSON.parse(sj.stdout).primaryType, "Treaty");
});

test("health exits 1 when the API says ok: false", async () => {
  mock.state.override = (req, res, url, body, send) => {
    if (url.pathname === "/api/v1/health") { send(200, { ok: false, version: "0.1.0", rpc: "degraded" }); return true; }
    return false;
  };
  try {
    const r = await cli(["health"]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /NOT OK/);
  } finally {
    mock.state.override = null;
  }
});

test("--help works for the top level and every command", async () => {
  const top = await runCli(["--help"]);
  assert.equal(top.code, 0);
  for (const c of ["feed", "deal", "agents", "agent", "contracts", "health", "schema", "try", "sign", "relay-treaty", "auth-fund", "mcp"]) {
    assert.match(top.stdout, new RegExp(`^  ${c}\\s`, "m"), `top help lists ${c}`);
    const h = await runCli([c, "--help"]);
    assert.equal(h.code, 0, `${c} --help`);
    assert.match(h.stdout, new RegExp(`^iruvo ${c} - `), `${c} help header`);
    assert.match(h.stdout, /Usage: iruvo /);
  }
  assert.equal((await runCli(["--version"])).stdout.trim(), "0.1.0");
  assert.equal((await runCli(["bogus"])).code, 2);
});

test("IRUVO_API env selects the API when --api is absent", async () => {
  const r = await runCli(["contracts", "--json"], { env: { IRUVO_API: mock.url } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).chainId, 4663);
});
