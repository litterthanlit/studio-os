// Draws assets/icon.svg and assets/icon.icns from Studio's mark. Both are committed, so only run this to change the icon:
//   node packages/mac/scripts/icon.mjs [folder for preview pictures]
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets");
const { chromium } = createRequire(path.join(assets, "../../../package.json"))("playwright");

const ACCENT = "#4B57DB";

/** Apple's continuous corner at (x, y), between the edge running along (ax, ay) and the one along (bx, by). */
function corner(x, y, radius, [ax, ay], [bx, by]) {
  const at = (back, on) => `${(x - ax * back * radius + bx * on * radius).toFixed(3)} ${(y - ay * back * radius + by * on * radius).toFixed(3)}`;
  return [
    `L${at(1.52866483, 0)}`,
    `C${at(1.08849323, 0)} ${at(0.86840689, 0)} ${at(0.66993427, 0.065496)}`,
    `L${at(0.63149399, 0.074911)}`,
    `C${at(0.37282392, 0.16905899)} ${at(0.16905899, 0.37282392)} ${at(0.074911, 0.63149399)}`,
    `L${at(0.065496, 0.66993427)}`,
    `C${at(0, 0.86840689)} ${at(0, 1.08849323)} ${at(0, 1.52866483)}`,
  ].join("");
}

function tile(left, top, size, radius) {
  const right = left + size;
  const bottom = top + size;
  return `M${left + size / 2} ${top}${corner(right, top, radius, [1, 0], [0, 1])}${corner(right, bottom, radius, [0, 1], [-1, 0])}`
    + `${corner(left, bottom, radius, [-1, 0], [0, -1])}${corner(left, top, radius, [0, -1], [1, 0])}Z`;
}

/** The mark is five rows, the first one short. */
function mark({ left, top, width, short, bar, gap, round }) {
  return Array.from({ length: 5 }, (_, row) =>
    `<rect x="${left}" y="${top + row * (bar + gap)}" width="${row === 0 ? short : width}" height="${bar}" rx="${round}" fill="${ACCENT}"/>`).join("");
}

function drawing({ canvas, side, radius, rows, shadow }) {
  const at = (canvas - side) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas}" height="${canvas}" viewBox="0 0 ${canvas} ${canvas}">
  <defs>
    <linearGradient id="paper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#F1F1EF"/></linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="${shadow.down}" stdDeviation="${shadow.blur}" flood-color="#000" flood-opacity="${shadow.opacity}"/></filter>
  </defs>
  <path d="${tile(at, at, side, radius)}" fill="url(#paper)" filter="url(#shadow)"/>
  ${mark(rows)}
</svg>
`;
}

const master = drawing({
  canvas: 1024, side: 824, radius: 185.4, shadow: { down: 12, blur: 14, opacity: 0.28 },
  rows: { left: 272, top: 349, width: 480, short: 230, bar: 50, gap: 19, round: 8 },
});

// Small sizes are drawn on whole pixels, or the rows blur into one grey block.
const small = {
  16: drawing({ canvas: 16, side: 14, radius: 3.2, shadow: { down: 0.4, blur: 0.4, opacity: 0.35 }, rows: { left: 4, top: 3, width: 8, short: 4, bar: 1, gap: 1, round: 0 } }),
  32: drawing({ canvas: 32, side: 26, radius: 5.8, shadow: { down: 0.6, blur: 0.7, opacity: 0.32 }, rows: { left: 8, top: 9, width: 16, short: 8, bar: 2, gap: 1, round: 0 } }),
  64: drawing({ canvas: 64, side: 52, radius: 11.6, shadow: { down: 1, blur: 1, opacity: 0.3 }, rows: { left: 16, top: 18, width: 32, short: 15, bar: 4, gap: 2, round: 0.5 } }),
  128: drawing({ canvas: 128, side: 104, radius: 23.2, shadow: { down: 1.5, blur: 1.8, opacity: 0.28 }, rows: { left: 34, top: 43, width: 60, short: 29, bar: 6, gap: 3, round: 1 } }),
};

async function pictures() {
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const page = await browser.newPage();
  const made = new Map();
  for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
    await page.setViewportSize({ width: size, height: size });
    const svg = (small[size] ?? master).replace(/width="\d+" height="\d+" viewBox/, `width="${size}" height="${size}" viewBox`);
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
    made.set(size, await page.screenshot({ omitBackground: true }));
  }
  await browser.close();
  return made;
}

/** An .icns file is a header and a list of PNGs, each behind its type and length. */
function icns(made) {
  const entry = (type, data) => {
    const header = Buffer.alloc(8);
    header.write(type, "latin1");
    header.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([header, data]);
  };
  const types = { icp4: 16, icp5: 32, ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
  return entry("icns", Buffer.concat(Object.entries(types).map(([type, size]) => entry(type, made.get(size)))));
}

const made = await pictures();
writeFileSync(path.join(assets, "icon.svg"), master);
writeFileSync(path.join(assets, "icon.icns"), icns(made));
const previews = process.argv[2];
if (previews) for (const [size, data] of made) writeFileSync(path.join(previews, `icon-${size}.png`), data);
console.log("Wrote assets/icon.svg and assets/icon.icns");
