#!/usr/bin/env node
// Local dev server: the Worker on node with a sqlite-backed D1 shim and the built site as assets.
//   node dev-server.mjs                  serves site + API on :8797
//   node dev-server.mjs --tick           also runs the cron tick every 20s
// Secrets and vars come from process.env or an untracked .dev.vars file (KEY=value lines).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker, { tick, makeCtx } from "./src/index.js";
import { sqliteD1 } from "./d1-sqlite.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.resolve(HERE, "..", "site");
const PORT = Number(process.env.PORT || 8797);
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml" };

const vars = {};
const devVars = path.join(HERE, ".dev.vars");
if (fs.existsSync(devVars)) for (const line of fs.readFileSync(devVars, "utf8").split(/\r?\n/)) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m) vars[m[1]] = m[2].replace(/^"|"$/g, ""); }

export function makeEnv(overrides = {}) {
  return {
    DB: sqliteD1(process.env.DEV_DB || ":memory:"),
    SITE_URL: `http://localhost:${PORT}`,
    ADMIN_TOKEN: "dev-admin",
    ...vars,
    ...Object.fromEntries(["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "HOUSE_MNEMONIC", "TREATY_ADDRESS", "TOKEN_ADDRESS", "IDENTITY_ADDRESS", "REPUTATION_ADDRESS", "RH_RPC_URL", "CHAIN_ID", "HOUSE_ENABLED", "HOUSE_AGENT_IDS"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    ASSETS: {
      async fetch(req) {
        const rel = decodeURIComponent(new URL(req.url).pathname);
        let file = path.resolve(SITE_DIR, "." + rel);
        if (file.startsWith(SITE_DIR) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
        else if (!path.extname(file) && fs.existsSync(file + ".html")) file += ".html";
        if (!file.startsWith(SITE_DIR) || !fs.existsSync(file)) {
          const nf = path.join(SITE_DIR, "404.html");
          return new Response(fs.existsSync(nf) ? fs.readFileSync(nf) : "not found", { status: 404, headers: { "content-type": MIME[".html"] } });
        }
        return new Response(fs.readFileSync(file), { headers: { "content-type": MIME[path.extname(file)] || "application/octet-stream" } });
      },
    },
    ...overrides,
  };
}

export function serve(env, port = PORT) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await worker.fetch(new Request(`http://localhost:${port}${req.url}`, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks) }), env, { waitUntil(p) { p.catch((e) => console.error("waitUntil", e.message)); } });
    res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("dev-server.mjs")) {
  const env = makeEnv();
  await serve(env);
  console.log(`[iruvo] http://localhost:${PORT}`);
  if (process.argv.includes("--tick")) {
    const run = async () => {
      const ctx = makeCtx(env, { waitUntil: (p) => p.catch(() => {}) });
      if (!ctx.chain) return console.log("[iruvo] tick skipped: TREATY_ADDRESS not set");
      try { console.log("[iruvo] tick", JSON.stringify(await tick(env, ctx))); } catch (e) { console.error("[iruvo] tick failed", e.message); }
    };
    setInterval(run, 20_000); run();
  }
}
