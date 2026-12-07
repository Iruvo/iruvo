// Dev helper: full-page screenshots with headless Chrome. Also prints console errors.
//   node scripts/shot.mjs <path> <name> [width] [height] [budgetMs]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [, , route = "/", name = "shot", w = "1280", h = "2400", budget = "6000"] = process.argv;
const CHROME = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => fs.existsSync(p));
const dir = path.join(os.tmpdir(), "iruvo-shots");
fs.mkdirSync(dir, { recursive: true });
const out = path.join(dir, `${name}.png`);
const r = spawnSync(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", `--user-data-dir=${path.join(dir, "profile")}`,
  `--window-size=${w},${h}`, `--virtual-time-budget=${budget}`, "--enable-logging=stderr", "--v=0", `--screenshot=${out}`,
  `http://localhost:48920${route}`,
], { encoding: "utf8", timeout: 60000 });
const errs = (r.stderr || "").split(/\r?\n/).filter((l) => /CONSOLE|Uncaught|ERR_/i.test(l));
import sharp from "sharp";
const meta = await sharp(out).metadata();
const tile = Number(process.env.TILE || 900);
const files = [];
for (let y = 0, i = 1; y < meta.height; y += tile, i++) {
  const hh = Math.min(tile, meta.height - y);
  const f = path.join(dir, `${name}-${i}.png`);
  await sharp(out).extract({ left: 0, top: y, width: meta.width, height: hh }).toFile(f);
  files.push(f);
}
console.log(`${meta.width}x${meta.height}`, files.join("\n"));
console.log(errs.length ? errs.join("\n") : "no console errors");

