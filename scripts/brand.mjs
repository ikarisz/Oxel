// Generates the Oxel brand vectors into brand/ (run: node scripts/brand.mjs).
// Everything sits on one pixel grid: the mark is an 8×8 ring with one 2×2 "placed pixel" in ember.
import { mkdirSync, writeFileSync } from "node:fs";

const INK = "#ededed"; // primary text of the graphite ramp
const INK_LIGHT = "#171717";
const EMBER = "#f2662e"; // the accent: iron oxide
const BG_TOP = "#232325", BG_BOT = "#141415";

const N = 12;
const MARK = [
  "....####....",
  "..########..",
  ".###....###.",
  ".##...ee.##.",
  "##....ee..##",
  "##........##",
  "##........##",
  "##........##",
  ".##......##.",
  ".###....###.",
  "..########..",
  "....####....",
];
const LETTERS = {
  O: [".####.", "##..##", "##..##", "##..##", "##..##", "##..##", "##..##", ".####."],
  X: ["##..##", "##..##", ".####.", "..##..", "..##..", ".####.", "##..##", "##..##"],
  E: ["######", "##....", "##....", "#####.", "##....", "##....", "##....", "######"],
  L: ["##....", "##....", "##....", "##....", "##....", "##....", "##....", "######"],
};

/** Merge runs of equal cells per row into rects → compact path data. */
function path(grid, ch, ox, oy, s) {
  let d = "";
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      if (row[x] !== ch) { x++; continue; }
      let e = x;
      while (row[e] === ch) e++;
      d += `M${ox + x * s} ${oy + y * s}h${(e - x) * s}v${s}h${-(e - x) * s}z`;
      x = e;
    }
  });
  return d;
}

const svg = (w, h, body, title) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" shape-rendering="crispEdges" role="img" aria-label="${title}"><title>${title}</title>${body}</svg>\n`;

mkdirSync("brand", { recursive: true });

// Mark (uses currentColor for the ring so it inherits text color in UI).
writeFileSync("brand/oxel-mark.svg", svg(N, N, `<path fill="currentColor" d="${path(MARK, "#", 0, 0, 1)}"/><path fill="${EMBER}" d="${path(MARK, "e", 0, 0, 1)}"/>`, "Oxel"));

// Lockups: mark + pixel wordmark, cell = 4.
function lockup(ink) {
  const s = 4;
  let x = 0, body = `<path fill="${ink}" d="${path(MARK, "#", 0, 0, s)}"/><path fill="${EMBER}" d="${path(MARK, "e", 0, 0, s)}"/>`;
  x = N * s + 5 * s;
  let word = "";
  for (const ch of "OXEL") {
    word += path(LETTERS[ch], "#", x, 2 * s, s);
    x += 6 * s + 2 * s;
  }
  body += `<path fill="${ink}" d="${word}"/>`;
  return svg(x - 2 * s, N * s, body, "Oxel");
}
writeFileSync("brand/oxel-logo-on-dark.svg", lockup(INK));
writeFileSync("brand/oxel-logo-on-light.svg", lockup(INK_LIGHT));

// macOS app icon, 1024 canvas, Apple grid: 824 tile at 100, radius 184.
{
  const cell = 40, o = (1024 - N * cell) / 2;
  let grid = "";
  for (let i = 0; i <= N; i++) grid += `M${o + i * cell} ${o}v${N * cell}M${o} ${o + i * cell}h${N * cell}`;
  const body =
    `<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${BG_TOP}"/><stop offset="1" stop-color="${BG_BOT}"/></linearGradient>` +
    `<clipPath id="c"><rect x="100" y="100" width="824" height="824" rx="184"/></clipPath></defs>` +
    `<g clip-path="url(#c)"><rect x="100" y="100" width="824" height="824" fill="url(#t)"/>` +
    `<path d="${grid}" stroke="#ffffff" stroke-opacity="0.05" stroke-width="2" fill="none"/>` +
    `<path fill="${INK}" d="${path(MARK, "#", o, o, cell)}"/><path fill="${EMBER}" d="${path(MARK, "e", o, o, cell)}"/></g>` +
    `<rect x="101" y="101" width="822" height="822" rx="183" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="2" shape-rendering="geometricPrecision"/>`;
  writeFileSync("brand/oxel-app-icon.svg", svg(1024, 1024, body, "Oxel"));
}
console.log("brand/ written");
