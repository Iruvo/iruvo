// One-off: derives background-free lockups from the paths in iruvo/brand/gen-final.mjs
// (that folder is read-only for this task). Output: site-src/static/brand/lockup-{ink,light}.svg
//   node scripts/gen-brand.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "..", "static", "brand");
mkdirSync(OUT, { recursive: true });

const diamond = (cx, cy, h) => `M${cx} ${cy - h}L${cx + h} ${cy}L${cx} ${cy + h}L${cx - h} ${cy}Z`;
const coin = (ink, accent) => `
  <path fill="${ink}" transform="translate(-20 -20)" d="M683.9 316.1A260 260 0 0 0 316.1 683.9L408 592A130 130 0 0 1 592 408Z"/>
  <path fill="${ink}" transform="translate(20 20)" d="M316.1 683.9A260 260 0 0 0 683.9 316.1L592 408A130 130 0 0 1 408 592Z"/>
  <path fill="${accent}" d="${diamond(500, 500, 76)}"/>`;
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

// Tight bounds: mark 112 tall, gap 34, wordmark 460 wide, small safety margin.
const ms = 112 / 560;
const W = 112 + 34 + 460;
const H = 112;
const ways = { ink: ["#07070A", "#FF6B4A"], light: ["#F6DACA", "#FF6B4A"] };
for (const [name, [ink, accent]] of Object.entries(ways)) {
  writeFileSync(
    path.join(OUT, `lockup-${name}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -10 ${W + 8} ${H + 20}" role="img" aria-label="Iruvo">
  <g transform="scale(${ms}) translate(-220 -220)">${coin(ink, accent)}
  </g>
  <g transform="translate(${112 + 34} 6)">${wordmark(ink, `wm-${name}`)}
  </g>
</svg>
`,
  );
}
console.log("wrote lockups to", OUT);
