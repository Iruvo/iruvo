#!/usr/bin/env node
// Pushes Worker secrets from iruvo/.secrets/ to Cloudflare without printing them.
// Generates ADMIN_TOKEN and IP_SALT if missing. Optional files, one secret each:
//   house.mnemonic -> HOUSE_MNEMONIC   openai.key -> OPENAI_API_KEY   anthropic.key -> ANTHROPIC_API_KEY   gemini.key -> GEMINI_API_KEY
// usage: node scripts/set-secrets.mjs [--wrangler path/to/wrangler.js]
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, "..");
const DIR = path.join(WORKER, "..", "..", ".secrets");
const i = process.argv.indexOf("--wrangler");
const wrangler = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(WORKER, "node_modules", "wrangler", "bin", "wrangler.js");
fs.mkdirSync(DIR, { recursive: true });
for (const n of ["admin-token", "ip-salt"]) if (!fs.existsSync(path.join(DIR, n))) fs.writeFileSync(path.join(DIR, n), crypto.randomBytes(24).toString("hex"), { mode: 0o600 });

const MAP = [["admin-token", "ADMIN_TOKEN"], ["ip-salt", "IP_SALT"], ["house.mnemonic", "HOUSE_MNEMONIC"], ["openai.key", "OPENAI_API_KEY"], ["anthropic.key", "ANTHROPIC_API_KEY"], ["gemini.key", "GEMINI_API_KEY"]];
for (const [file, name] of MAP) {
  const p = path.join(DIR, file);
  if (!fs.existsSync(p)) { console.log(`skip ${name} (no .secrets/${file})`); continue; }
  const value = fs.readFileSync(p, "utf8").trim();
  if (!value) { console.log(`skip ${name} (empty)`); continue; }
  const r = spawnSync(process.execPath, [wrangler, "secret", "put", name], { cwd: WORKER, input: value, encoding: "utf8" });
  console.log(r.status === 0 ? `ok   ${name}` : `FAIL ${name}: ${(r.stderr || r.stdout).split("\n").filter(Boolean).slice(-2).join(" ")}`);
}
