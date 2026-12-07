// Crawls the built site: every internal link, asset and #fragment must resolve. Also lints copy rules.
//   node scripts/check-links.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "..", "..", "site");
const WORKER = [/^\/api\//, /^\/mcp$/, /^\/llms\.txt$/, /^\/feed\.xml$/, /^\/agents\/[^/]+\.json$/, /^\/treaty\/[a-z0-9_]+$/];

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(OUT);
const html = files.filter((f) => f.endsWith(".html"));
const css = files.filter((f) => f.endsWith(".css"));
const problems = [];
const external = new Set();
const ids = new Map();

const resolveFile = (p) => {
  const clean = decodeURIComponent(p);
  const direct = path.join(OUT, clean);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  const idx = path.join(direct, "index.html");
  if (fs.existsSync(idx)) return idx;
  return null;
};
const idsOf = (file) => {
  if (!ids.has(file)) ids.set(file, new Set([...fs.readFileSync(file, "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  return ids.get(file);
};

let checked = 0;
for (const f of html) {
  const rel = "/" + path.relative(OUT, f).replace(/\\/g, "/");
  const src = fs.readFileSync(f, "utf8");
  const refs = [...src.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    if (!ref || ref.startsWith("mailto:") || ref.startsWith("data:")) continue;
    if (/^https?:\/\//.test(ref)) { external.add(ref); continue; }
    if (ref === "#") { problems.push(`${rel}: bare "#" link`); continue; }
    let [pathPart, frag] = ref.split("#");
    pathPart = pathPart.split("?")[0];
    checked++;
    if (!pathPart) { if (frag && !idsOf(f).has(frag)) problems.push(`${rel}: #${frag} not found on page`); continue; }
    if (!pathPart.startsWith("/")) { problems.push(`${rel}: relative link "${ref}" (use absolute paths)`); continue; }
    if (WORKER.some((re) => re.test(pathPart))) continue;
    const target = resolveFile(pathPart);
    if (!target) { problems.push(`${rel}: broken link ${ref}`); continue; }
    if (frag && target.endsWith(".html") && !idsOf(target).has(frag)) problems.push(`${rel}: ${ref} -> fragment #${frag} missing in ${path.relative(OUT, target)}`);
  }
  // copy and config lint
  const text = src.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ");
  if (/\{(NPM|CA)\}/.test(src)) problems.push(`${rel}: unreplaced placeholder`);
  if (/connect\s+(your\s+)?wallet/i.test(text)) problems.push(`${rel}: mentions connecting a wallet`);
  if (/revolutionar|own blockchain|moon|guarantee[sd]? (profit|return)/i.test(text)) problems.push(`${rel}: banned phrase`);
  const hype = [...text.matchAll(/[^.]*\b(buyback|burn|yield)[^.]*\./gi)].map((m) => m[0].trim().replace(/\s+/g, " "));
  for (const h of hype) console.log(`  review (${rel}): ${h}`);
  if (/npx\s/.test(text) && !/\bnpm\b.*configured/.test(src) && !fs.readFileSync(path.join(OUT, "config.js"), "utf8").match(/npmPackage:\s*"[^"]+"/)) problems.push(`${rel}: npx command present but no npm package configured`);
}
for (const f of css) {
  const src = fs.readFileSync(f, "utf8");
  for (const m of src.matchAll(/url\(([^)]+)\)/g)) {
    const u = m[1].replace(/['"]/g, "");
    if (u.startsWith("data:") || /^https?:/.test(u)) continue;
    if (!resolveFile(u.split("?")[0])) problems.push(`${path.relative(OUT, f)}: missing asset ${u}`);
  }
}
for (const need of ["favicon.svg", "favicon-32.png", "favicon-16.png", "apple-touch-icon.png", "og-image.png", "robots.txt", "sitemap.xml", "404.html", "config.js"]) if (!fs.existsSync(path.join(OUT, need))) problems.push(`missing ${need}`);
if (fs.existsSync(path.join(OUT, "llms.txt"))) problems.push("llms.txt must not be built (the Worker serves it)");

console.log(`pages: ${html.length}, internal references checked: ${checked}, external links: ${external.size}`);
for (const e of [...external].sort()) console.log(`  external: ${e}`);
if (problems.length) { console.log("\nPROBLEMS"); problems.forEach((p) => console.log("  " + p)); process.exit(1); }
console.log("no broken links");
