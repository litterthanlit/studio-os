import type OpenAI from "openai";
import { imageUrlBlock, modelFamily, modelFor, tracedCompletion } from "@/lib/ai/model-router";

export const JUDGE_RUBRIC = ["intent", "craft", "hierarchy", "originality"] as const;
export type JudgeCriterion = (typeof JUDGE_RUBRIC)[number];

/** A rendered design to compare: a PNG data URL (lib/render) or an https image URL. */
export type JudgeCandidate = { id: string; image: string };

export type JudgeContext = {
  /** What the designer asked for. */
  prompt: string;
  /** Reference images the design should follow, labelled like every other model call. */
  references?: Array<{ url: string; label?: string }>;
  /** Compiled brief or directives, as plain text. */
  brief?: string;
  /** The model that generated the candidates; the judge must be another family. */
  generatorModel: string;
};

export type RegionIssue = {
  candidateId: string;
  /** x, y, width, height as fractions of the image (0–1). */
  bbox: [number, number, number, number];
  issue: string;
};

export type JudgeVerdict = {
  /** A candidate id, or "tie" when the samples disagree or call it even. */
  winner: string;
  /** 0–1. Below 0.5 means the judge could not separate the two. */
  confidence: number;
  /** Mean 1–10 score per criterion per candidate id, over all samples. */
  scores: Record<JudgeCriterion, Record<string, number>>;
  rationale: string;
  regionIssues: RegionIssue[];
  /** Both position orders picked the same winner. */
  swapConsistent: boolean;
  samples: number;
  judgeModel: string;
};

export class JudgeFamilyError extends Error {
  constructor(readonly judgeModel: string, readonly generatorModel: string) {
    super(`Judge ${judgeModel} shares the generator's family (${modelFamily(generatorModel)}); set MODEL_ROUTE_PAIRWISE_JUDGE to another family`);
    this.name = "JudgeFamilyError";
  }
}

export class JudgeOutputError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message);
    this.name = "JudgeOutputError";
  }
}

/** Throws when the judge would grade its own family's work. */
export function assertIndependentJudge(judgeModel: string, generatorModel: string): void {
  if (modelFamily(judgeModel) === modelFamily(generatorModel)) throw new JudgeFamilyError(judgeModel, generatorModel);
}

/** One sample's answer, in position terms ("1" is the first image shown). */
type PositionalSample = {
  winner: "1" | "2" | "tie";
  scores: Record<JudgeCriterion, { "1": number; "2": number }>;
  rationale: string;
  regionIssues: Array<{ design: "1" | "2"; bbox: [number, number, number, number]; issue: string }>;
};

const SYSTEM = `You are a senior product and brand designer judging two rendered designs for the same brief.
Judge only what is visible. Score each design 1-10 on:
- intent: follows the brief and the reference images (layout, type, color, mood) where they apply
- craft: alignment, spacing rhythm, typography, contrast, polish; nothing broken or overflowing
- hierarchy: one clear focal point, readable order, obvious primary action
- originality: a considered point of view rather than a generic template
Then pick the better design overall, or "tie" only if they are genuinely equal.
List concrete problems as regions: a box in fractions of that image (x, y, width, height between 0 and 1) and one sentence.
Answer with JSON only:
{"winner":"1"|"2"|"tie","scores":{"intent":{"1":n,"2":n},"craft":{"1":n,"2":n},"hierarchy":{"1":n,"2":n},"originality":{"1":n,"2":n}},"rationale":"two or three sentences","regionIssues":[{"design":"1"|"2","bbox":[x,y,w,h],"issue":"..."}]}`;

function clampScore(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("score is not a number");
  return Math.min(10, Math.max(1, n));
}

/** Parses and validates one sample; throws JudgeOutputError on anything off-schema. */
export function parseJudgeSample(raw: string): PositionalSample {
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new JudgeOutputError("Judge returned no JSON", raw);
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const winner = String(parsed.winner);
    if (winner !== "1" && winner !== "2" && winner !== "tie") throw new Error(`winner "${winner}"`);
    const scoresIn = parsed.scores as Record<string, Record<string, unknown>>;
    const scores = Object.fromEntries(
      JUDGE_RUBRIC.map((criterion) => {
        const entry = scoresIn?.[criterion];
        if (!entry) throw new Error(`missing ${criterion}`);
        return [criterion, { "1": clampScore(entry["1"]), "2": clampScore(entry["2"]) }];
      }),
    ) as PositionalSample["scores"];
    const regionIssues = (Array.isArray(parsed.regionIssues) ? parsed.regionIssues : []).flatMap((entry) => {
      const region = entry as { design?: unknown; bbox?: unknown; issue?: unknown };
      const design = String(region.design);
      const bbox = Array.isArray(region.bbox) ? region.bbox.map(Number) : [];
      if ((design !== "1" && design !== "2") || bbox.length !== 4 || bbox.some((n) => !Number.isFinite(n)) || typeof region.issue !== "string") return [];
      const clamped = bbox.map((n) => Math.min(1, Math.max(0, n))) as [number, number, number, number];
      return [{ design: design as "1" | "2", bbox: clamped, issue: region.issue.slice(0, 240) }];
    });
    return { winner, scores, rationale: String(parsed.rationale ?? "").slice(0, 800), regionIssues };
  } catch (error) {
    throw new JudgeOutputError(`Judge output off-schema: ${error instanceof Error ? error.message : String(error)}`, raw);
  }
}

function buildMessages(first: JudgeCandidate, second: JudgeCandidate, ctx: JudgeContext): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const references = ctx.references ?? [];
  const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
    { type: "text", text: `Brief: ${ctx.prompt}${ctx.brief ? `\n\nDirectives:\n${ctx.brief}` : ""}` },
  ];
  references.forEach((reference, index) => {
    content.push({ type: "text", text: `Reference ${index + 1}${reference.label ? ` · ${reference.label}` : ""}` });
    content.push(imageUrlBlock(reference.url, "low"));
  });
  content.push({ type: "text", text: "Design 1" }, imageUrlBlock(first.image, "high"));
  content.push({ type: "text", text: "Design 2" }, imageUrlBlock(second.image, "high"));
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content },
  ];
}

export type JudgeComplete = (messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[], model: string) => Promise<string>;

const defaultComplete: JudgeComplete = async (messages, model) => {
  const response = await tracedCompletion("verify.judge", {
    model,
    messages,
    max_tokens: 4000,
    temperature: 0.2,
    response_format: { type: "json_object" },
  });
  return response.choices[0]?.message?.content ?? "";
};

/**
 * Pairwise comparison on the rubric. Runs two samples with the images in both orders (A,B then
 * B,A) so position bias cancels; a winner needs both orders to agree. The judge model must be
 * another family than the generator (`assertIndependentJudge`).
 */
export async function compare(
  a: JudgeCandidate,
  b: JudgeCandidate,
  ctx: JudgeContext,
  options: { model?: string; complete?: JudgeComplete } = {},
): Promise<JudgeVerdict> {
  const judgeModel = options.model ?? modelFor("pairwiseJudge");
  assertIndependentJudge(judgeModel, ctx.generatorModel);
  const complete = options.complete ?? defaultComplete;

  const orders: Array<[JudgeCandidate, JudgeCandidate]> = [
    [a, b],
    [b, a],
  ];
  const samples = await Promise.all(
    orders.map(async ([first, second]) => {
      const raw = await complete(buildMessages(first, second, ctx), judgeModel);
      return { first, second, sample: parseJudgeSample(raw) };
    }),
  );

  const winners = samples.map(({ first, second, sample }) => (sample.winner === "tie" ? "tie" : sample.winner === "1" ? first.id : second.id));
  const swapConsistent = winners[0] === winners[1];
  const scores = Object.fromEntries(
    JUDGE_RUBRIC.map((criterion) => [
      criterion,
      Object.fromEntries(
        [a, b].map((candidate) => [
          candidate.id,
          samples.reduce((sum, { first, sample }) => sum + sample.scores[criterion][first.id === candidate.id ? "1" : "2"], 0) / samples.length,
        ]),
      ),
    ]),
  ) as JudgeVerdict["scores"];
  const total = (id: string) => JUDGE_RUBRIC.reduce((sum, criterion) => sum + scores[criterion][id]!, 0) / JUDGE_RUBRIC.length;
  const margin = Math.abs(total(a.id) - total(b.id));
  const winner = swapConsistent ? winners[0]! : "tie";
  const confidence = !swapConsistent ? 0.25 : winner === "tie" ? 0.5 : Math.min(1, 0.6 + margin / 10);

  return {
    winner,
    confidence: Number(confidence.toFixed(2)),
    scores,
    rationale: samples.map(({ sample }) => sample.rationale).filter(Boolean).join(" "),
    regionIssues: samples.flatMap(({ first, second, sample }) =>
      sample.regionIssues.map((issue) => ({ candidateId: issue.design === "1" ? first.id : second.id, bbox: issue.bbox, issue: issue.issue })),
    ),
    swapConsistent,
    samples: samples.length,
    judgeModel,
  };
}

export type CritiqueVerdict = {
  scores: Record<JudgeCriterion, number>;
  rationale: string;
  regionIssues: RegionIssue[];
  judgeModel: string;
};

const CRITIQUE_SYSTEM = `You are a senior product and brand designer critiquing one rendered design against its brief.
Judge only what is visible. Score the design 1-10 on:
- intent: follows the brief and reference images (layout, type, color, mood) where they apply
- craft: alignment, spacing rhythm, typography, contrast, polish; nothing broken, colliding, or overflowing
- hierarchy: one clear focal point, readable order, obvious primary action
- originality: a considered point of view rather than a generic template
List only concrete, high-impact visual or layout problems as regions: a box in fractions of the image (x, y, width, height between 0 and 1) and one direct sentence. Return an empty regionIssues array if the design already looks strong and clean.
Answer with JSON only:
{"scores":{"intent":n,"craft":n,"hierarchy":n,"originality":n},"rationale":"one or two sentences","regionIssues":[{"bbox":[x,y,w,h],"issue":"..."}]}`;

/** Parses and validates one single-design critique sample; throws JudgeOutputError off-schema. */
export function parseCritiqueSample(raw: string, candidateId: string): Omit<CritiqueVerdict, "judgeModel"> {
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new JudgeOutputError("Judge returned no JSON", raw);
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const scoresIn = parsed.scores as Record<string, unknown>;
    const scores = Object.fromEntries(
      JUDGE_RUBRIC.map((criterion) => [criterion, clampScore(scoresIn?.[criterion])]),
    ) as Record<JudgeCriterion, number>;
    const regionIssues = (Array.isArray(parsed.regionIssues) ? parsed.regionIssues : []).flatMap((entry) => {
      const region = entry as { bbox?: unknown; issue?: unknown };
      const bbox = Array.isArray(region.bbox) ? region.bbox.map(Number) : [];
      if (bbox.length !== 4 || bbox.some((n) => !Number.isFinite(n)) || typeof region.issue !== "string" || !region.issue.trim()) return [];
      const clamped = bbox.map((n) => Math.min(1, Math.max(0, n))) as [number, number, number, number];
      return [{ candidateId, bbox: clamped, issue: region.issue.trim().slice(0, 240) }];
    });
    return { scores, rationale: String(parsed.rationale ?? "").slice(0, 800), regionIssues };
  } catch (error) {
    throw new JudgeOutputError(`Critique output off-schema: ${error instanceof Error ? error.message : String(error)}`, raw);
  }
}

function buildCritiqueMessages(candidate: JudgeCandidate, ctx: JudgeContext): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const references = ctx.references ?? [];
  const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
    { type: "text", text: `Brief: ${ctx.prompt}${ctx.brief ? `\n\nDirectives:\n${ctx.brief}` : ""}` },
  ];
  references.forEach((reference, index) => {
    content.push({ type: "text", text: `Reference ${index + 1}${reference.label ? ` · ${reference.label}` : ""}` });
    content.push(imageUrlBlock(reference.url, "low"));
  });
  content.push({ type: "text", text: "Rendered design" }, imageUrlBlock(candidate.image, "high"));
  return [
    { role: "system", content: CRITIQUE_SYSTEM },
    { role: "user", content },
  ];
}

/**
 * Single-design independent visual critique for round 1 when deterministic checks pass.
 * Enforces cross-family independence via `assertIndependentJudge`.
 */
export async function critique(
  candidate: JudgeCandidate,
  ctx: JudgeContext,
  options: { model?: string; complete?: JudgeComplete } = {},
): Promise<CritiqueVerdict> {
  const judgeModel = options.model ?? modelFor("pairwiseJudge");
  assertIndependentJudge(judgeModel, ctx.generatorModel);
  const complete = options.complete ?? defaultComplete;
  const raw = await complete(buildCritiqueMessages(candidate, ctx), judgeModel);
  const sample = parseCritiqueSample(raw, candidate.id);
  return { ...sample, judgeModel };
}

