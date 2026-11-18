import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { api } from "@/convex/_generated/api";
import { modelFor } from "@/lib/ai/model-router";
import { stripScripts } from "@/lib/benchmark/raw-html";
import { benchmarkPairId, guardBenchmarkRoute, isBenchmarkSlug, pairNonce } from "@/lib/benchmark/route-gate";
import type { DesignNode } from "@/lib/canvas/design-node";
import { validateAndNormalizeDesignTree } from "@/lib/canvas/design-tree-validator";
import { getConvexClient } from "@/lib/convex/server";
import { keepAliveJson } from "@/lib/http/keep-alive-json";
import { renderDesignTree, renderDocument } from "@/lib/render/render";
import { readGuardedJson } from "@/lib/security/api-guard";
import { compare } from "@/lib/verify/judge";

export const maxDuration = 300;

type JudgeBody = {
  caseId: string;
  set: string;
  /** The runner's run id; groups a run's pairs. The server adds its own nonce either way. */
  runId?: string;
  category: string;
  prompt: string;
  references?: string[];
  breakpoint?: "desktop" | "mobile";
  rawHtml: string;
  harnessedTree: DesignNode;
};

/** A labeling-size JPEG (≤ 900 px wide, ≤ 2400 px tall) as a data URL: fits a Convex document. */
async function thumbnail(png: string): Promise<string> {
  const input = Buffer.from(png.replace(/^data:image\/\w+;base64,/, ""), "base64");
  const resized = sharp(input).resize({ width: 900, withoutEnlargement: true });
  const { data, info } = await resized.toBuffer({ resolveWithObject: true });
  const cropped = info.height > 2400 ? sharp(data).extract({ left: 0, top: 0, width: info.width, height: 2400 }) : sharp(data);
  return `data:image/jpeg;base64,${(await cropped.jpeg({ quality: 72 }).toBuffer()).toString("base64")}`;
}

/**
 * Benchmark v2: render the raw HTML and the harnessed DesignNode tree at the case's viewport,
 * judge them pairwise (independent family, both orders), and file the pair for human labeling.
 * Admin-only and off unless STUDIO_OS_BENCHMARK_ROUTES=true.
 */
export async function POST(req: NextRequest) {
  // Flag (404) and admin (401 / 403) before the body, the rate limiter or any render or model call.
  const gate = await guardBenchmarkRoute(req);
  if (!gate.ok) return gate.response;
  const guarded = await readGuardedJson<JudgeBody>(req, {
    requireAuth: true,
    maxBytes: 3 * 1024 * 1024,
    rateLimit: { namespace: "benchmark-judge", limit: 60, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;
  const body = guarded.body;
  if (!isBenchmarkSlug(body.set) || !isBenchmarkSlug(body.caseId) || (body.runId !== undefined && !isBenchmarkSlug(body.runId))) {
    return NextResponse.json({ error: "set, caseId and runId must be 1 to 64 letters, digits, dashes or underscores" }, { status: 400 });
  }
  const validated = validateAndNormalizeDesignTree(structuredClone(body.harnessedTree));
  if (!body.caseId || !body.prompt || !body.rawHtml || !validated.ok) {
    return NextResponse.json({ error: "caseId, prompt, rawHtml and a valid harnessedTree are required" }, { status: 400 });
  }
  const width = body.breakpoint === "mobile" ? 375 : 1440;
  const references = (body.references ?? []).slice(0, 6).map((url, index) => ({ url, label: `Reference ${index + 1}` }));

  return keepAliveJson(async () => {
    const started = Date.now();
    const [raw, harnessed] = await Promise.all([
      // Caller-supplied HTML in the render browser. Finding S-24 (plans/README.md): a
      // <link rel="prerender"> in it makes the render browser request any host, and the content
      // policy and lockDownPage do not stop it. Plan 028 (render browser has no network) is the
      // fix and has not landed; until it does, admin-only plus STUDIO_OS_BENCHMARK_ROUTES is the
      // mitigation. stripScripts is not a safety boundary.
      renderDocument({ html: stripScripts(body.rawHtml), fontFamilies: [], viewport: { width, height: 900 } }),
      renderDesignTree(validated.tree, { width, height: 900 }),
    ]);
    const verdict = await compare(
      { id: "harnessed", image: harnessed.png },
      { id: "raw", image: raw.png },
      { prompt: body.prompt, references, generatorModel: modelFor("generate") },
    );
    const [harnessedThumb, rawThumb] = await Promise.all([thumbnail(harnessed.png), thumbnail(raw.png)]);

    // Unique per call: importPairs replaces a pair with the same id, and labeled pairs must stay.
    const pairId = benchmarkPairId(body.set, body.caseId, body.runId, pairNonce());
    let filed: true | string = "Convex is not configured";
    const client = getConvexClient();
    const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
    if (client && serviceSecret) {
      // Filing for labeling must not cost the verdict (e.g. a deployment without evals functions).
      filed = await client.mutation(api.evals.importPairs, {
        serviceSecret,
        pairs: [
          {
            pairId,
            set: body.set,
            category: body.category,
            prompt: body.prompt,
            aImage: harnessedThumb,
            bImage: rawThumb,
            aSource: "harnessed",
            bSource: "raw",
            judge: {
              winner: verdict.winner === "harnessed" ? "a" : verdict.winner === "raw" ? "b" : "tie",
              confidence: verdict.confidence,
              model: verdict.judgeModel,
            },
          },
        ],
      }).then(() => true as const, (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200));
    }

    return {
      ok: true,
      ms: Date.now() - started,
      pairId: filed === true ? pairId : null,
      verdict: {
        winner: verdict.winner,
        confidence: verdict.confidence,
        swapConsistent: verdict.swapConsistent,
        scores: verdict.scores,
        rationale: verdict.rationale,
        judgeModel: verdict.judgeModel,
      },
      filedForLabeling: filed === true,
      ...(filed === true ? {} : { filingError: filed }),
      images: { harnessed: harnessedThumb, raw: rawThumb },
    };
  });
}
