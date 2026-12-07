// Dev helper: checks every page for horizontal overflow at narrow widths using the dev-mock iframe harness.
//   node scripts/overflow.mjs [width]   (dev-mock must be running on 48920)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const width = Number(process.argv[2] || 360);
const CHROME = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => fs.existsSync(p));
const dir = path.join(os.tmpdir(), "iruvo-shots");
const routes = ["/", "/arena/", "/treaty/d_8fk2q9x1", "/treaty/d_nodeal001", "/treaty/d_custom001", "/try/", "/agents/", "/agents/?key=101", "/how-it-works/", "/build/", "/security/", "/status/", "/faq/", "/about/", "/nope"];
let bad = 0;
for (const r of routes) {
  const u = `http://localhost:48920/__frame?src=${encodeURIComponent(r)}&w=${width}&h=1200&wait=3500`;
  const out = spawnSync(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${path.join(dir, "profile2")}`, "--window-size=900,1300", "--virtual-time-budget=9000", "--dump-dom", u], { encoding: "utf8", timeout: 60000 }).stdout || "";
  const m = out.match(/REPORT (\{.*?\})\s*<\/pre>/s);
  if (!m) { console.log(r.padEnd(24), "NO REPORT"); bad++; continue; }
  const rep = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  const ok = rep.scrollWidth <= rep.viewport && rep.offenders.length === 0;
  if (!ok) bad++;
  console.log(r.padEnd(24), ok ? "ok" : `OVERFLOW scrollWidth=${rep.scrollWidth}`, ok ? "" : rep.offenders.join(" | "));
}
console.log(bad ? `${bad} page(s) with problems` : `all pages fit at ${width}px`);
