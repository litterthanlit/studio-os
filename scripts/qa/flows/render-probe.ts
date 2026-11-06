import { writeFileSync } from "node:fs";
import path from "node:path";
import type { QaFlow } from "../types";

type ProbeBody = {
  ok: boolean;
  ms: number;
  error?: string;
  runtime: Record<string, unknown>;
  fonts?: { family: string; loaded: boolean }[];
  dataUrl?: string;
};

/** Server-side Chromium renders a fixture tree on the test copy, with real fonts. */
export const renderProbe: QaFlow = {
  name: "render-probe",
  async run(session, check) {
    const { status, body } = await session.apiFetch<ProbeBody>("/api/render/probe?image=1");
    const { dataUrl, ...summary } = body;
    console.log(`  probe ${status}: ${JSON.stringify(summary)}`);
    check(status === 200 && body.ok, `server render succeeds (${body.error ?? "ok"})`);
    check(Boolean(body.fonts?.length) && body.fonts!.every((font) => font.loaded), "design fonts load in the server render");
    if (dataUrl) {
      const file = path.join(session.shotsDir, "server-render-probe.png");
      writeFileSync(file, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ""), "base64"));
      console.log(`  saved ${file}`);
    }
  },
};
