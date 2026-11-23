/**
 * Browser QA against a Vercel test copy.
 *
 *   npm run qa:preview -- <preview-url> [flow ...]
 *
 * Signs in with "Continue as a local user", runs the named flows (all when none are given)
 * and writes screenshots to qa-screenshots/<timestamp>/. Needs VERCEL_AUTOMATION_BYPASS_SECRET.
 */
import path from "node:path";
import { openPreview, signInAsLocalUser } from "./session";
import type { QaFlow } from "./types";
import { renderProbe } from "./flows/render-probe";
import { generate } from "./flows/generate";
import { exportZip } from "./flows/export";
import { judge } from "./flows/judge";
import { toneConflict } from "./flows/tone-conflict";
import { screenSet } from "./flows/screen-set";
import { promptOnly } from "./flows/prompt-only";
import { mobileArtboard } from "./flows/mobile-artboard";
import { verifyStrip } from "./flows/verify-strip";
import { implReview } from "./flows/impl-review";
import { mcpOauth } from "./flows/mcp-oauth";

const FLOWS: QaFlow[] = [renderProbe, generate, exportZip, judge, toneConflict, screenSet, promptOnly, mobileArtboard, verifyStrip, implReview, mcpOauth];

async function main() {
  const [baseUrl, ...requested] = process.argv.slice(2);
  if (!baseUrl) throw new Error("usage: npm run qa:preview -- <preview-url> [flow ...]");
  const unknown = requested.filter((name) => !FLOWS.some((flow) => flow.name === name));
  if (unknown.length) throw new Error(`unknown flow(s): ${unknown.join(", ")}; known: ${FLOWS.map((f) => f.name).join(", ")}`);
  const flows = requested.length ? FLOWS.filter((flow) => requested.includes(flow.name)) : FLOWS;

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const session = await openPreview(baseUrl, path.resolve("qa-screenshots", stamp));
  const failures: string[] = [];
  try {
    await signInAsLocalUser(session);
    await session.shot("signed-in");
    for (const flow of flows) {
      console.log(`flow ${flow.name}`);
      const check = (ok: boolean, label: string) => {
        console.log(`  ${ok ? "pass" : "FAIL"} ${label}`);
        if (!ok) failures.push(`${flow.name}: ${label}`);
      };
      try {
        await flow.run(session, check);
      } catch (error) {
        await session.shot(`${flow.name}-error`).catch(() => undefined);
        check(false, `threw: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    await session.close();
  }
  console.log(`screenshots: ${session.shotsDir}`);
  if (failures.length) {
    console.log(`qa:preview failed (${failures.length}):\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`qa:preview passed (${flows.length} flow${flows.length === 1 ? "" : "s"})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
