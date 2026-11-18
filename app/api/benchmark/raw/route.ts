import { NextRequest, NextResponse } from "next/server";
import { callModel, imageUrlBlock, modelFor } from "@/lib/ai/model-router";
import { extractHtmlDocument } from "@/lib/benchmark/raw-html";
import { guardBenchmarkRoute } from "@/lib/benchmark/route-gate";
import { keepAliveJson } from "@/lib/http/keep-alive-json";
import { readGuardedJson } from "@/lib/security/api-guard";

export const maxDuration = 300;

type RawBody = { prompt: string; references?: string[]; breakpoint?: "desktop" | "mobile" };

/**
 * Benchmark v2 baseline: the same frontier model with no harness (no brief, taste compile,
 * DesignNode schema or verification) writes one HTML page for the prompt and references.
 * Admin-only and off unless STUDIO_OS_BENCHMARK_ROUTES=true: each call is a 16k-token generation.
 */
export async function POST(req: NextRequest) {
  // Flag (404) and admin (401 / 403) before the body, the rate limiter or the model.
  const gate = await guardBenchmarkRoute(req);
  if (!gate.ok) return gate.response;
  const guarded = await readGuardedJson<RawBody>(req, {
    requireAuth: true,
    rateLimit: { namespace: "benchmark-raw", limit: 60, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;
  const prompt = String(guarded.body.prompt ?? "").trim().slice(0, 2000);
  if (!prompt) return NextResponse.json({ error: "prompt is required" }, { status: 400 });
  const references = (guarded.body.references ?? []).filter((url) => typeof url === "string").slice(0, 6);
  const width = guarded.body.breakpoint === "mobile" ? 375 : 1440;

  return keepAliveJson(async () => {
    const started = Date.now();
    const model = modelFor("generate");
    const answer = await callModel({
      step: "benchmark.raw",
      model,
      maxTokens: 16_000,
      temperature: 0.7,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Design this screen and return it as one complete, self-contained HTML document with inline CSS (Google Fonts links are fine, no JavaScript), designed for a ${width}px wide viewport.\n\n${prompt}${references.length ? `\n\nFollow the reference images.` : ""}`,
            },
            ...references.map((url) => imageUrlBlock(url, "low")),
          ],
        },
      ],
    });
    const html = extractHtmlDocument(answer);
    if (!html) return { ok: false, error: "The model returned no HTML document", ms: Date.now() - started };
    return { ok: true, html, model, ms: Date.now() - started };
  });
}
