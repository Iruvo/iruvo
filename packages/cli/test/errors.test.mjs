import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startMock, runCli, freePort } from "./helpers.mjs";

let mock;
before(async () => { mock = await startMock(); });
after(() => mock.close());

const oneLine = (stderr) => {
  const lines = stderr.trim().split("\n");
  assert.equal(lines.length, 1, `expected one line, got: ${stderr}`);
  assert.doesNotMatch(stderr, /\n\s+at |node:internal|Error:/);
  return lines[0];
};

test("429 gives one clear line, exit 1, and mentions Retry-After", async () => {
  mock.state.override = (req, res, url, body, send) => { send(429, { error: "ip limit reached", code: "rate_limited" }, { "retry-after": "60" }); return true; };
  try {
    const r = await runCli(["feed", "--api", mock.url]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
    assert.match(oneLine(r.stderr), /^iruvo: rate limited by http:\/\/127\.0\.0\.1:\d+ \(HTTP 429\): ip limit reached; retry after 60s$/);
  } finally { mock.state.override = null; }
});

test("429 with a non-JSON body is still one line", async () => {
  mock.state.override = (req, res) => { res.writeHead(429, { "content-type": "text/html" }); res.end("<html>Too many</html>"); return true; };
  try {
    const r = await runCli(["agents", "--api", mock.url]);
    assert.equal(r.code, 1);
    assert.match(oneLine(r.stderr), /rate limited .*HTTP 429/);
  } finally { mock.state.override = null; }
});

test("non-JSON 200 response is reported, not parsed", async () => {
  mock.state.override = (req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>Cloudflare challenge</html>"); return true; };
  try {
    const r = await runCli(["feed", "--api", mock.url]);
    assert.equal(r.code, 1);
    assert.match(oneLine(r.stderr), /GET \/api\/v1\/feed returned a non-JSON response \(HTTP 200, text\/html\)/);
  } finally { mock.state.override = null; }
});

test("truncated JSON is a non-JSON error", async () => {
  mock.state.override = (req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end('{"items": [{"id":'); return true; };
  try {
    const r = await runCli(["feed", "--api", mock.url]);
    assert.equal(r.code, 1);
    assert.match(oneLine(r.stderr), /non-JSON response/);
  } finally { mock.state.override = null; }
});

test("5xx with a JSON error shows its message and code", async () => {
  mock.state.override = (req, res, url, body, send) => { send(503, { error: "indexer is catching up", code: "unavailable" }); return true; };
  try {
    const r = await runCli(["contracts", "--api", mock.url]);
    assert.equal(r.code, 1);
    assert.match(oneLine(r.stderr), /HTTP 503: indexer is catching up \[unavailable\]/);
  } finally { mock.state.override = null; }
});

test("5xx with an HTML body does not dump the page", async () => {
  mock.state.override = (req, res) => { res.writeHead(502, { "content-type": "text/html" }); res.end("<html>" + "x".repeat(5000) + "</html>"); return true; };
  try {
    const r = await runCli(["health", "--api", mock.url]);
    assert.equal(r.code, 1);
    const line = oneLine(r.stderr);
    assert.match(line, /HTTP 502/);
    assert.ok(line.length < 300);
  } finally { mock.state.override = null; }
});

test("unreachable host: one line, exit 1", async () => {
  const port = await freePort();
  const r = await runCli(["feed", "--api", `http://127.0.0.1:${port}`]);
  assert.equal(r.code, 1);
  assert.match(oneLine(r.stderr), new RegExp(`^iruvo: cannot reach http://127\\.0\\.0\\.1:${port}: ECONNREFUSED`));
});

test("unresolvable host: one line, exit 1", async () => {
  const r = await runCli(["feed", "--api", "http://iruvo-does-not-exist.invalid"]);
  assert.equal(r.code, 1);
  assert.match(oneLine(r.stderr), /cannot reach http:\/\/iruvo-does-not-exist\.invalid/);
});

test("--debug adds request lines and a stack trace; default does not", async () => {
  const port = await freePort();
  const plain = await runCli(["feed", "--api", `http://127.0.0.1:${port}`]);
  assert.doesNotMatch(plain.stderr, /\n\s+at /);
  const dbg = await runCli(["feed", "--debug", "--api", `http://127.0.0.1:${port}`]);
  assert.match(dbg.stderr, /> GET http:\/\/127\.0\.0\.1:\d+\/api\/v1\/feed/);
  assert.match(dbg.stderr, /\n\s+at /);
});

test("bad --api URL is a usage error (exit 2)", async () => {
  for (const bad of ["not a url", "ftp://example.com"]) {
    const r = await runCli(["feed", "--api", bad]);
    assert.equal(r.code, 2);
    oneLine(r.stderr);
  }
});

test("unknown option is a usage error", async () => {
  const r = await runCli(["feed", "--bogus"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Unknown option '--bogus'/);
});
