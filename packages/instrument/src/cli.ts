import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { pageScript, stillScript, workshopScript } from "./bundle";
import { check } from "./check";
import { discover, type Finding } from "./discover";
import { measure, type Measured } from "./measure";
import { play } from "./play";
import { bind, draft, MAPS, SHEET } from "./sheet";
import { save } from "./save";
import type { Sheet } from "./types";

const FOUND = ".studio-os/instrument-found.json";
const HELP = `Play a running app like an instrument.

  discover <folder>   Try every number in the app and list what each one does
  check <folder>      Prove the controls in ${SHEET}, and draw each one low, as written and high
  play <folder>       Open the app with its controls
  measure <folder>    How fast the app runs by itself and while a hand moves each control

Options
  --at 3,20,50        Which seconds of the app to look at
  --press 2,n         Keys to press first, to reach another view
  --size 480x300      How large to draw while trying
`;

const [command, folder, ...rest] = process.argv.slice(2);
const option = (name: string) => rest[rest.indexOf(`--${name}`) + 1 || rest.length];
const at = option("at")?.split(",").map(Number);
const size = option("size")?.split("x").map(Number);
async function main() {
  if (!folder || !["discover", "check", "play", "measure"].includes(command)) return void console.log(HELP);
  const root = resolve(folder);
  const title = basename(root).replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());
  if (command === "play") {
    const { url, close } = await play(root);
    console.log(`Open ${url}`);
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void close().then(() => process.exit(0)));
    return;
  }
  const args = process.platform === "linux" ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] : [];
  // Without a window most browsers draw without the graphics card, and then a measurement says little.
  const headless = command !== "measure" || (process.platform === "linux" && !process.env.DISPLAY);
  const browser = await chromium.launch({ headless, args, executablePath: process.env.CHROMIUM_PATH || undefined, channel: process.env.CHROMIUM_PATH || existsSync(chromium.executablePath()) ? undefined : "chrome" });
  try {
    if (command === "measure") return print(await measure(root, { browser, ...(size ? { size: { width: size[0], height: size[1] } } : {}) }));
    const [page, still, workshop] = await Promise.all([pageScript(), stillScript(), workshopScript()]);
    const shared = { browser, scripts: { page, still, workshop }, ...(at ? { moments: at } : {}), ...(size ? { size: { width: size[0], height: size[1] } } : {}) };
    if (command === "discover") {
      const found = await discover(root, { ...shared, press: option("press")?.split(",") ?? [], log: (line) => console.log(line) });
      save(join(root, FOUND), JSON.stringify({ moments: found.moments, findings: found.findings }, null, 1));
      save(join(root, FOUND.replace(".json", ".md")), report(title, found.moments, found.findings, found.app.skipped));
      if (!existsSync(join(root, SHEET))) save(join(root, SHEET), JSON.stringify(draft(found, title), null, 2));
      console.log(`${found.findings.filter((f) => f.binding.how !== "none").length} of ${found.findings.length} numbers change the app while it runs. They are in ${FOUND.replace(".json", ".md")}.`);
      if (found.app.skipped.length) console.log(`Not read:\n${found.app.skipped.map((s) => `  ${s.file}. ${s.why}`).join("\n")}`);
      return;
    }
    const sheet = JSON.parse(readFileSync(join(root, SHEET), "utf8")) as Sheet;
    const whole = existsSync(join(root, FOUND)) ? bind(sheet.controls, sheet.title, JSON.parse(readFileSync(join(root, FOUND), "utf8")) as { findings: Finding[] }) : sheet;
    const result = await check(root, whole, shared);
    for (const { seconds, picture } of result.sheets) save(join(root, `.studio-os/instrument-check-${seconds}s.png`), picture);
    for (const c of result.controls) console.log(`${c.label.padEnd(16)} low ${(c.low * 100).toFixed(1)}%  high ${(c.high * 100).toFixed(1)}%  pushed ${(c.beyond * 100).toFixed(1)}%${c.motion ? "  motion" : ""}`);
    if (result.notes.length) console.log(result.notes.map((n) => `· ${n}`).join("\n"));
    if (result.problems.length) {
      console.log(result.problems.map((p) => `✗ ${p}`).join("\n"));
      process.exitCode = 1;
      return;
    }
    save(join(root, SHEET), JSON.stringify(whole, null, 2));
    save(join(root, MAPS), JSON.stringify(result.maps));
    console.log(`Every control changes the picture at both ends, and the app looks the same when it starts from those numbers. Only your eyes can say whether it is any good:\n${result.sheets.map((s) => `  .studio-os/instrument-check-${s.seconds}s.png`).join("\n")}`);
  } finally {
    await browser.close();
  }
}

function print({ plain, resting, playing }: Measured) {
  const row = (name: string, pace: Measured["plain"], rest = "") => console.log(`${name.padEnd(16)} ${pace.fps.toFixed(1).padStart(5)} fps  frame ${pace.frame.typical.toFixed(1)} ms, 1 in 20 over ${pace.frame.worst.toFixed(1)} ms${rest}`);
  row("The app alone", plain);
  row("With controls", resting);
  for (const p of playing) row(p.label, p.pace, `  ${p.delay.many ? `hand to frame ${p.delay.typical.toFixed(1)} ms, 1 in 20 over ${p.delay.worst.toFixed(1)} ms` : "the hand never reached it, so nothing was measured"}  reloads ${p.reloads}, requests ${p.requests}`);
}

function report(title: string, moments: number[], findings: Finding[], skipped: { file: string; why: string }[]) {
  const most = (f: Finding) => Math.max(...f.effect);
  const cell = (x: string) => x.replaceAll("|", "\\|");
  const playable = findings.filter((f) => f.binding.how !== "none").sort((a, b) => most(b) - most(a));
  const table = (list: Finding[]) => `| Id | Now | Moved % | Safe | Reached by | Line | Code |
| --- | --- | --- | --- | --- | --- | --- |
${list.map((f) => `| \`${cell(f.cell.id)}\` | ${f.cell.text} | ${f.like ? "not on screen then" : f.motion ? "over time" : f.effect.map((e) => (e * 100).toFixed(1)).join(" / ")} | ${f.limits?.map((n) => Number(n.toPrecision(3))).join(" to ") ?? "not known"} | ${f.binding.how === "replay" ? `replay, ${(f.cost ?? 0).toFixed(1)} ms` : f.cell.clock ? "live, a speed" : "live"} | ${f.cell.line} | \`${cell(f.cell.code.replaceAll("`", "'"))}\` |`).join("\n")}`;
  const why = new Map<string, Finding[]>();
  for (const f of findings) if (f.binding.how === "none") why.set(f.binding.why, [...(why.get(f.binding.why) ?? []), f]);
  return `# What the numbers in ${title} do

Each number was changed by itself while the app ran. **Moved** is the share of the picture that changed at ${moments.join(", ")} seconds. It says how much changes, not how good it is. **Over time** means that it changes how things move, so one still shows nothing. **Safe** is how far it went and still drew a picture. Text in the tables comes from the app's code.

${table(playable.filter((f) => f.cell.lang !== "css"))}

## Styles

These belong to the page around the artwork.

${table(playable.filter((f) => f.cell.lang === "css"))}

## Not playable

${[...why].map(([reason, list]) => `**${reason}** ${list.length} numbers.\n\n${list.map((f) => `- \`${f.cell.id}\` ${f.cell.text}`).join("\n")}`).join("\n\n")}
${skipped.length ? `\n## Files that were not read\n\n${skipped.map((s) => `- \`${s.file}\` ${s.why}`).join("\n")}\n` : ""}`;
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
