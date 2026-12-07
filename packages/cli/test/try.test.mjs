import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startMock, runCli, dealFixture, TRANSCRIPT } from "./helpers.mjs";

let mock;
before(async () => { mock = await startMock(); });
after(() => mock.close());

const stages = (finalStatus, verdictOk = true) => {
  const base = { id: "d_try00001", kind: "try", terms: null, txs: [], verdict: null, deliverable: null, onchain: null, settledAt: null };
  const withTerms = dealFixture().terms;
  return [
    dealFixture({ ...base, status: "negotiating", transcript: TRANSCRIPT.slice(0, 1) }),
    dealFixture({ ...base, status: "negotiating", transcript: TRANSCRIPT.slice(0, 2) }),
    dealFixture({ ...base, status: "agreed", terms: withTerms, transcript: TRANSCRIPT }),
    dealFixture({ ...base, status: "funded", terms: withTerms, transcript: TRANSCRIPT, txs: [dealFixture().txs[0]] }),
    dealFixture({
      ...base, status: finalStatus, terms: withTerms, transcript: TRANSCRIPT, txs: dealFixture().txs,
      verdict: { by: "auto", ok: verdictOk, reason: verdictOk ? "all 2 checks passed" : "total differs", checks: [{ name: "total matches", ok: verdictOk }] },
    }),
  ];
};

const run = (args) => runCli([...args, "--api", mock.url], { env: { IRUVO_POLL_MS: "60" } });

test("try --preset follows the deal until completed, printing each message and status once", async () => {
  mock.state.tryPolls = 0;
  mock.state.tryStages = stages("completed");
  const r = await run(["try", "--preset", "csv-total"]);
  assert.equal(r.code, 0, r.stderr);

  const post = mock.state.requests.find((q) => q.method === "POST" && q.path === "/api/v1/try");
  assert.deepEqual(post.body, { preset: "csv-total" });

  const lines = r.stdout.split("\n");
  const statuses = lines.filter((l) => l.startsWith("status:"));
  assert.deepEqual(statuses, ["status: negotiating", "status: negotiating -> agreed", "status: agreed -> funded", "status: funded -> completed"]);
  for (const note of ["I need the 12-row log totalled.", "Fine at 0.25.", '"Deal."']) {
    assert.equal(r.stdout.split(note).length - 1, 1, `${note} printed exactly once`);
  }
  assert.match(r.stdout, /\[round 1\] client/);
  assert.match(r.stdout, /\[round 3\] client \(openai gpt-4o-mini\) accept/);
  assert.match(r.stdout, /tx create\s+0x1111/);
  assert.match(r.stdout, /verdict: PASS by auto: all 2 checks passed/);
  // order: message 1 appears before the first status change
  assert.ok(r.stdout.indexOf("[round 1]") < r.stdout.indexOf("negotiating -> agreed"));
});

test("try ends with exit 1 when the deal is refunded", async () => {
  mock.state.tryPolls = 0;
  mock.state.tryStages = stages("refunded", false);
  const r = await run(["try", "--preset", "usdg-supply"]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /status: funded -> refunded/);
  assert.match(r.stdout, /verdict: FAIL by auto: total differs/);
  assert.match(r.stderr, /deal ended as refunded/);
});

test("try --custom sends custom text; --json prints only the final deal", async () => {
  mock.state.tryPolls = 0;
  mock.state.tryStages = stages("completed");
  const r = await run(["try", "--custom", "Reverse the string 'iruvo'", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const post = mock.state.requests.findLast((q) => q.method === "POST" && q.path === "/api/v1/try");
  assert.deepEqual(post.body, { custom: "Reverse the string 'iruvo'" });
  const j = JSON.parse(r.stdout);
  assert.equal(j.status, "completed");
});

test("try --no-follow returns after starting", async () => {
  const r = await run(["try", "--preset", "address-dedupe", "--no-follow"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /started d_try00001/);
});

test("try validates input", async () => {
  assert.equal((await run(["try"])).code, 2);
  assert.equal((await run(["try", "--preset", "nope"])).code, 2);
  assert.equal((await run(["try", "--preset", "csv-total", "--custom", "x"])).code, 2);
  assert.equal((await run(["try", "--custom", "x".repeat(401)])).code, 2);
});

test("try surfaces a 429 from the house budget as one line", async () => {
  mock.state.override = (req, res, url, body, send) => {
    if (req.method === "POST" && url.pathname === "/api/v1/try") {
      send(429, { error: "daily house budget reached", code: "rate_limited" }, { "retry-after": "3600" });
      return true;
    }
    return false;
  };
  try {
    const r = await run(["try", "--preset", "csv-total"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /rate limited .*HTTP 429.*daily house budget reached; retry after 3600s/);
    assert.equal(r.stderr.trim().split("\n").length, 1);
  } finally {
    mock.state.override = null;
  }
});
