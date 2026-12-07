// Final Iruvo brand set: coin mark + heavy wordmark. Writes SVGs to iruvo/brand/final.
// node iruvo/brand/gen-final.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "final");
mkdirSync(OUT, { recursive: true });

const ways = {
  peach: { bg: "#F6DACA", ink: "#07070A", accent: "#07070A" },
  coral: { bg: "#F6DACA", ink: "#07070A", accent: "#FF6B4A" },
  night: { bg: "#0F1222", ink: "#F6DACA", accent: "#FF6B4A" },
};

const diamond = (cx, cy, h) => `M${cx} ${cy - h}L${cx + h} ${cy}L${cx} ${cy + h}L${cx - h} ${cy}Z`;

// Coin mark, drawn in a 1000x1000 space centred on (500,500); visual bounds about 220..780.
const coin = (c) => `
  <path fill="${c.ink}" transform="translate(-20 -20)" d="M683.9 316.1A260 260 0 0 0 316.1 683.9L408 592A130 130 0 0 1 592 408Z"/>
  <path fill="${c.ink}" transform="translate(20 20)" d="M316.1 683.9A260 260 0 0 0 683.9 316.1L592 408A130 130 0 0 1 408 592Z"/>
  <path fill="${c.accent}" d="${diamond(500, 500, 76)}"/>`;

// Heavy wordmark, 100 units tall, ~460 wide. Butt caps + miter joins, flat baseline via clip.
const wordmark = (ink, id) => `
  <clipPath id="${id}"><rect x="-20" y="0" width="520" height="100"/></clipPath>
  <g clip-path="url(#${id})" fill="none" stroke="${ink}" stroke-width="26" stroke-linejoin="miter" stroke-miterlimit="4">
    <path d="M13 0V100"/>
    <g transform="translate(46 0)">
      <path d="M13 0V100"/>
      <path d="M13 13H43A22 22 0 0 1 43 57H13"/>
      <path d="M38 60L66 112"/>
    </g>
    <path transform="translate(146 0)" d="M13 0V58A29 29 0 0 0 71 58V0"/>
    <path transform="translate(250 0)" d="M6 -8L45 108L84 -8"/>
    <circle cx="410" cy="50" r="37"/>
  </g>`;

const W = { w: 460, h: 100 };

const write = (name, body) => writeFileSync(path.join(OUT, name), body);

for (const [way, c] of Object.entries(ways)) {
  // Avatar / app icon / Pons logo: 1000x1000 with background.
  write(
    `avatar-${way}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" role="img" aria-label="Iruvo">
  <rect width="1000" height="1000" fill="${c.bg}"/>
  <g transform="translate(500 500) scale(1.3) translate(-500 -500)">${coin(c)}
  </g>
</svg>
`,
  );

  // Horizontal lockup, background included. Mark about 112 tall, wordmark 100 tall.
  const ms = 112 / 560; // mark visual height 560 -> 112
  const lw = 112 + 34 + W.w; // mark + gap + wordmark
  const pad = 60;
  write(
    `lockup-${way}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${lw + pad * 2} ${112 + pad * 2}" role="img" aria-label="Iruvo">
  <rect width="${lw + pad * 2}" height="${112 + pad * 2}" fill="${c.bg}"/>
  <g transform="translate(${pad} ${pad}) scale(${ms}) translate(-220 -220)">${coin(c)}
  </g>
  <g transform="translate(${pad + 112 + 34} ${pad + 6})">${wordmark(c.ink, `wm-${way}`)}
  </g>
</svg>
`,
  );

  // X banner 1500x500: lockup centred (clear of the avatar overlap at bottom-left).
  const bs = 1.45;
  const bw = lw * bs;
  const bx = (1500 - bw) / 2;
  const by = (500 - 112 * bs) / 2 - 18;
  write(
    `banner-${way}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1500 500" role="img" aria-label="Iruvo">
  <rect width="1500" height="500" fill="${c.bg}"/>
  <g transform="translate(${bx.toFixed(1)} ${by.toFixed(1)}) scale(${bs})">
    <g transform="scale(${ms}) translate(-220 -220)">${coin(c)}
    </g>
    <g transform="translate(${112 + 34} 6)">${wordmark(c.ink, `bw-${way}`)}
    </g>
  </g>
</svg>
`,
  );
}

// Transparent standalone mark (for overlays, favicons): two colour options.
for (const [name, c] of Object.entries({ ink: ways.coral, light: { ...ways.night } })) {
  write(
    `mark-transparent-${name}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="190 190 620 620" role="img" aria-label="Iruvo">${coin(c)}
</svg>
`,
  );
}

writeFileSync(
  path.join(OUT, "preview.html"),
  `<!doctype html><meta charset="utf-8"><title>Iruvo final</title>
<style>body{margin:0;background:#888;font:13px system-ui}
.g{display:grid;grid-template-columns:260px 1fr;gap:12px;padding:12px;align-items:center}
img{display:block;max-width:100%}</style>
${Object.keys(ways)
  .map(
    (w) => `<div class="g"><img src="avatar-${w}.svg" width="260"><img src="lockup-${w}.svg"></div>
<div style="padding:0 12px 12px"><img src="banner-${w}.svg"></div>`,
  )
  .join("\n")}`,
);
console.log("wrote final set to", OUT);
