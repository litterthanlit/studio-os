import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { api } from "@/convex/_generated/api";
import { modelFor } from "@/lib/ai/model-router";
import { stripScripts } from "@/lib/benchmark/raw-html";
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
  category: string;
  prompt: string;
  references?: string[];
  breakpoint?: "desktop" | "mobile";
  /** The raw arm: an HTML page (default pairing) or a DesignNode tree (pairing "raw-designnode"). */
  rawHtml?: string;
  rawTree?: DesignNode;
  pairing?: "raw-html" | "raw-designnode";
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
 */
export async function POST(req: NextRequest) {
  const guarded = await readGuardedJson<JudgeBody>(req, {
    requireAuth: true,
    maxBytes: 3 * 1024 * 1024,
    rateLimit: { namespace: "benchmark-judge", limit: 60, windowMs: 60 * 60 * 1000 },
  });
  if (!guarded.ok) return guarded.response;
  const body = guarded.body;
  const validated = validateAndNormalizeDesignTree(structuredClone(body.harnessedTree));
  const pairing = body.pairing === "raw-designnode" ? "raw-designnode" : "raw-html";
  const rawTree = pairing === "raw-designnode" && body.rawTree ? validateAndNormalizeDesignTree(structuredClone(body.rawTree)) : null;
  const rawReady = pairing === "raw-designnode" ? Boolean(rawTree?.ok) : Boolean(body.rawHtml);
  if (!body.caseId || !body.prompt || !rawReady || !validated.ok) {
    return NextResponse.json({ error: "caseId, prompt, a valid harnessedTree and the raw arm (rawHtml, or a valid rawTree for raw-designnode) are required" }, { status: 400 });
  }
  const width = body.breakpoint === "mobile" ? 375 : 1440;
  const references = (body.references ?? []).slice(0, 6).map((url, index) => ({ url, label: `Reference ${index + 1}` }));

  return keepAliveJson(async () => {
    const started = Date.now();
    const [raw, harnessed] = await Promise.all([
      rawTree?.ok
        ? renderDesignTree(rawTree.tree, { width, height: 900 })
        : renderDocument({ html: stripScripts(body.rawHtml!), fontFamilies: [], viewport: { width, height: 900 } }),
      renderDesignTree(validated.tree, { width, height: 900 }),
    ]);
    const verdict = await compare(
      { id: "harnessed", image: harnessed.png },
      { id: "raw", image: raw.png },
      { prompt: body.prompt, references, generatorModel: modelFor("generate") },
    );
    const [harnessedThumb, rawThumb] = await Promise.all([thumbnail(harnessed.png), thumbnail(raw.png)]);

    let filed: true | string = "Convex is not configured";
    const client = getConvexClient();
    const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET;
    if (client && serviceSecret) {
      // Filing for labeling must not cost the verdict (e.g. a deployment without evals functions).
      filed = await client.mutation(api.evals.importPairs, {
        serviceSecret,
        pairs: [
          {
            pairId: pairing === "raw-designnode" ? `${body.set}:${body.caseId}:designnode` : `${body.set}:${body.caseId}`,
            set: body.set,
            category: body.category,
            prompt: body.prompt,
            aImage: harnessedThumb,
            bImage: rawThumb,
            aSource: "harnessed",
            bSource: pairing === "raw-designnode" ? "raw-designnode" : "raw",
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
