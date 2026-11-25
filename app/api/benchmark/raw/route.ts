import { NextRequest, NextResponse } from "next/server";
import { cacheablePromptParts, callModel, imageUrlBlock, modelFor, tracedCompletion } from "@/lib/ai/model-router";
import { extractHtmlDocument } from "@/lib/benchmark/raw-html";
import { parseRawDesignNodeAnswer, parseRawMode, rawDesignNodePrompt } from "@/lib/benchmark/raw-designnode";
import { guardBenchmarkRoute } from "@/lib/benchmark/route-gate";
import { BREAKPOINT_WIDTHS } from "@/lib/canvas/compose";
import { resolveDesignMediaUrls } from "@/lib/canvas/design-media-resolver";
import { validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { keepAliveJson } from "@/lib/http/keep-alive-json";
import { readGuardedJson } from "@/lib/security/api-guard";

export const maxDuration = 300;

type RawBody = { prompt: string; references?: string[]; breakpoint?: "desktop" | "mobile"; mode?: unknown };

/**
 * Benchmark v2 baselines: the same frontier model with no harness.
 * - mode "html" (default): writes one HTML page for the prompt and references (no brief, taste
 *   compile, DesignNode schema or verification).
 * - mode "designnode": writes a DesignNode tree from the same schema prompt the harness uses,
 *   with only the brief (no intent brief, taste, knobs, grammar or verify). The tree is only
 *   validated and its photo intents resolved, so it renders like a harnessed tree.
 * Any other mode is a 400. Both modes take the same capped prompt and references.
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
  const width = guarded.body.breakpoint === "mobile" ? BREAKPOINT_WIDTHS.mobile : BREAKPOINT_WIDTHS.desktop;
  const mode = parseRawMode(guarded.body.mode);
  if (!mode) return NextResponse.json({ error: 'mode must be "html" or "designnode"' }, { status: 400 });

  if (mode === "designnode") {
    const breakpoint = guarded.body.breakpoint === "mobile" ? "mobile" : "desktop";
    return keepAliveJson(async () => {
      const started = Date.now();
      const model = modelFor("generate");
      const { prefix, suffix } = rawDesignNodePrompt({ prompt, breakpoint, hasReferences: references.length > 0 });
      const response = await tracedCompletion("benchmark.raw-designnode", {
        model,
        max_tokens: 16_000,
        temperature: 0.7,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: [...cacheablePromptParts(prefix, suffix), ...references.map((url) => imageUrlBlock(url, "low"))] }],
      });
      const answer = response.choices[0]?.message?.content ?? "";
      const finishReason = response.choices[0]?.finish_reason ?? null;
      let parsed: unknown;
      try {
        parsed = parseRawDesignNodeAnswer(answer, finishReason);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `The model returned no DesignNode JSON (${why}; finish ${finishReason}, ${answer.length} chars)`.slice(0, 300), parseError: describeParseError(answer), ms: Date.now() - started };
      }
      const validated = validateAndNormalizeDesignTree(parsed);
      if (!validated.ok) return { ok: false, error: `Invalid DesignNode tree: ${validated.reason}`.slice(0, 300), ms: Date.now() - started };
      const tree = await resolveDesignMediaUrls(validated.tree);
      return { ok: true, tree, model, ms: Date.now() - started };
    });
  }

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

/** Where a model answer stops being JSON: the parser's message and the text around that position. */
function describeParseError(answer: string): { message: string; excerpt: string; head: string; tail: string } {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  const body = start >= 0 && end > start ? answer.slice(start, end + 1) : answer;
  let message = "no JSON object";
  let position = -1;
  try {
    JSON.parse(body);
    message = "parses when trimmed to its outer braces";
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
    position = Number(/position (\d+)/.exec(message)?.[1] ?? -1);
  }
  return {
    message: message.slice(0, 200),
    excerpt: position >= 0 ? body.slice(Math.max(0, position - 160), position + 160) : "",
    head: answer.slice(0, 160),
    tail: answer.slice(-160),
  };
}
