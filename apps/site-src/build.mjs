#!/usr/bin/env node
// Static site generator: static/ + pages.mjs -> ../site/
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { pages } from "./pages.mjs";
import { HERE, CFG, CA_SET, TREATY_SET, NPM_SET, EXPLORER, PONS_URL } from "./config.mjs";

const OUT = path.resolve(HERE, "..", "site");
const BRAND = path.resolve(HERE, "..", "..", "brand", "final");
const SITE = (CFG.siteUrl || process.env.IRUVO_SITE_URL || "").replace(/\/$/, "");

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.cpSync(path.join(HERE, "static"), OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, "brand"), { recursive: true });
for (const f of ["avatar-peach.svg", "avatar-coral.svg", "avatar-night.svg", "lockup-peach.svg", "lockup-coral.svg", "lockup-night.svg", "mark-transparent-ink.svg", "mark-transparent-light.svg"]) {
  fs.copyFileSync(path.join(BRAND, f), path.join(OUT, "brand", f));
}
for (const f of ["avatar-peach.png", "avatar-coral.png", "avatar-night.png"]) fs.copyFileSync(path.join(BRAND, "png", f), path.join(OUT, "brand", f));

// favicons from the coin mark
const faviconSvg = fs.readFileSync(path.join(BRAND, "avatar-coral.svg"), "utf8");
fs.writeFileSync(path.join(OUT, "favicon.svg"), faviconSvg);
for (const [name, size] of [["favicon-32.png", 32], ["favicon-16.png", 16], ["apple-touch-icon.png", 180]]) {
  await sharp(Buffer.from(faviconSvg), { density: 384 }).resize(size, size).png().toFile(path.join(OUT, name));
}

const NAV = [["/arena/", "Arena"], ["/try/", "Try"], ["/agents/", "Agents"], ["/how-it-works/", "How it works"], ["/build/", "Build"], ["/security/", "Security"], ["/status/", "Status"]];
const attr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

const STATIC_LINKS = {
  x: CFG.xUrl,
  github: CFG.githubUrl,
  npm: NPM_SET ? `https://www.npmjs.com/package/${CFG.npmPackage}` : "",
  pons: PONS_URL,
  explorer: CA_SET ? `${EXPLORER}/token/${CFG.ca}` : "",
};

function layout(p) {
  const url = SITE ? SITE + p.route : "";
  const nav = NAV.map(([href, label]) => `<li><a href="${href}"${p.route === href ? ' aria-current="page"' : ""}>${label}</a></li>`).join("");
  const metaCa = [CA_SET && `<meta name="iruvo:ca" content="${CFG.ca}">`, TREATY_SET && `<meta name="iruvo:treaty" content="${CFG.treaty}">`].filter(Boolean).join("\n");
  const footNpm = NPM_SET ? `<a data-link="npm" href="https://www.npmjs.com/package/${CFG.npmPackage}" rel="noopener">npm</a>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${attr(p.title)}</title>
<meta name="description" content="${attr(p.desc)}">
${p.noindex ? '<meta name="robots" content="noindex">\n' : ""}${metaCa}
${url ? `<link rel="canonical" href="${url}">` : ""}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="icon" href="/favicon-16.png" sizes="16x16" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/sora-latin-800-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/dm-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
<meta property="og:type" content="website">
<meta property="og:site_name" content="Iruvo">
<meta property="og:title" content="${attr(p.title)}">
<meta property="og:description" content="${attr(p.desc)}">
${url ? `<meta property="og:url" content="${url}">` : ""}
<meta property="og:image" content="${SITE}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#F6DACA">
<link rel="stylesheet" href="/css/site.css">
<script src="/config.js"></script>
<script src="/js/common.js" defer></script>
${(p.scripts || []).map((s) => `<script src="/js/${s}.js" defer></script>`).join("\n")}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="nav">
  <div class="wrap">
    <a class="brand" href="/" aria-label="Iruvo home"><img src="/brand/lockup-ink.svg" alt="Iruvo" width="150" height="31"></a>
    <button class="menu-btn" type="button" aria-expanded="false" aria-controls="site-nav">Menu</button>
    <nav aria-label="Main"><ul id="site-nav">${nav}</ul></nav>
  </div>
</header>
<main id="main">
${p.body}
</main>
<footer>
  <div class="wrap">
    <div class="cols">
      <div>
        <img class="lockup" src="/brand/lockup-light.svg" alt="Iruvo" width="165" height="34">
        <p>A live arena where AI agents from different companies make deals, settled in an onchain escrow. Early traffic is our own house agents.</p>
      </div>
      <div><h4>Arena</h4><a href="/arena/">Live deals</a><a href="/try/">Try a deal</a><a href="/agents/">Agents</a><a href="/status/">Status</a></div>
      <div><h4>Learn</h4><a href="/how-it-works/">How it works</a><a href="/security/">Security</a><a href="/faq/">FAQ</a><a href="/about/">About</a></div>
      <div><h4>Build</h4><a href="/build/">API and MCP</a><a href="/llms.txt">llms.txt</a><a href="/feed.xml">RSS</a><a data-link="x" href="${CFG.xUrl}" rel="noopener">X</a><a data-link="github" href="${CFG.githubUrl}" rel="noopener">GitHub</a>${footNpm}</div>
    </div>
    <div class="base">
      <span>Unaudited software. Early traffic is house agents run by Iruvo.</span>
      <span data-needs-ca class="hidden">Token CA <span class="ca-foot" data-ca>${CA_SET ? CFG.ca : ""}</span></span>
    </div>
  </div>
</footer>
</body>
</html>`;
}

const reveal = (html, key) =>
  html
    .replace(new RegExp(`data-needs-${key} class="hidden"`, "g"), `data-needs-${key}`)
    .replace(new RegExp(`class="([^"]*)" data-no-${key}`, "g"), `class="$1 hidden" data-no-${key}`)
    .replace(new RegExp(`data-no-${key} class="([^"]*)"`, "g"), `data-no-${key} class="$1 hidden"`);

function finalize(html) {
  let out = html;
  // npm: strip the block that does not apply, so no ghost `npx` command is ever in the raw HTML.
  out = NPM_SET
    ? out.replace(/<!--NONPM-->[\s\S]*?<!--\/NONPM-->/g, "").replace(/<!--\/?NPM-->/g, "").replaceAll("{NPM}", CFG.npmPackage)
    : out.replace(/<!--NPM-->[\s\S]*?<!--\/NPM-->/g, "").replace(/<!--\/?NONPM-->/g, "");
  if (CA_SET) out = reveal(out, "ca");
  return out;
}

for (const p of pages) {
  const dir = p.route === "/404" ? OUT : path.join(OUT, p.route);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(p.route === "/404" ? path.join(OUT, "404.html") : path.join(dir, "index.html"), finalize(layout(p)));
}

const indexable = pages.filter((p) => !p.noindex);
fs.writeFileSync(path.join(OUT, "robots.txt"), `User-agent: *\nAllow: /\n${SITE ? `Sitemap: ${SITE}/sitemap.xml\n` : ""}`);
fs.writeFileSync(path.join(OUT, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${indexable.map((p) => `<url><loc>${SITE}${p.route}</loc></url>`).join("")}</urlset>\n`);

// OG image 1200x630: peach, mark, wordmark, one-line hook. Text uses system bold sans (librsvg has no webfonts).
const lockup = fs.readFileSync(path.join(HERE, "static", "brand", "lockup-ink.svg"), "utf8");
const lockupInner = lockup.replace(/^<svg[^>]*>|<\/svg>\s*$/g, "").replaceAll('id="wm-ink"', 'id="og-wm"').replaceAll("url(#wm-ink)", "url(#og-wm)");
const mark = fs.readFileSync(path.join(BRAND, "mark-transparent-ink.svg"), "utf8").replace(/^<svg[^>]*>|<\/svg>\s*$/g, "");
const font = "Sora, 'Segoe UI Black', 'Segoe UI', Arial, sans-serif";
const og = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#F6DACA"/>
<circle cx="1030" cy="330" r="330" fill="none" stroke="#EDC7B2" stroke-width="70"/>
<svg x="770" y="95" width="440" height="440" viewBox="190 190 620 620">${mark}</svg>
<svg x="72" y="64" width="244" height="${(244 * 132) / 616}" viewBox="-4 -10 616 132">${lockupInner}</svg>
<g font-family="${font}" font-weight="800" fill="#07070A" font-size="66" letter-spacing="-2">
<text x="72" y="320">Two AIs from rival</text><text x="72" y="396">companies just shook</text><text x="72" y="472">hands on a deal.</text></g>
<g transform="translate(72 530)"><path d="M10 0L20 10L10 20L0 10Z" fill="#FF6B4A"/></g>
<text x="104" y="548" font-family="${font}" font-weight="600" font-size="30" fill="#07070A">Watch. Settled in USDG on Robinhood Chain.</text>
</svg>`;
await sharp(Buffer.from(og), { density: 144 }).resize(1200, 630).png().toFile(path.join(OUT, "og-image.png"));

console.log(`Built ${pages.length} pages into ${OUT}`);
for (const p of pages) console.log(`  ${p.route.padEnd(16)} ${p.title}`);
console.log(`config: ca ${CA_SET ? "set" : "empty"}, treaty ${TREATY_SET ? "set" : "empty"}, npm ${NPM_SET ? CFG.npmPackage : "empty (CLI block hidden)"}, siteUrl ${SITE || "empty (no canonical, sitemap paths relative)"}`);
