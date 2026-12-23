import { readFile, writeFile } from "node:fs/promises";
import executable from "@sparticuz/chromium";
import { chromium } from "playwright-core";
import { capture } from "./capture.mjs";

const settings = JSON.parse(await readFile("request.json", "utf8"));
const browser = await chromium.launch({ executablePath: await executable.executablePath(), timeout: 15_000 });
try {
  const frame = await capture(browser, "http://127.0.0.1:" + settings.port, settings);
  await writeFile("frame.json", JSON.stringify(frame), { flag: "wx" });
} finally {
  await browser.close();
}
