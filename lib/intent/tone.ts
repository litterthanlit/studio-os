// lib/intent/tone.ts
// Tone conflicts between the brief and its references (harness fix 3).
//
// References drive form: layout, type scale, grid, palette structure. When the
// prompt states a tone the references contradict (benchmark v2, CR-1: "a playful,
// colorful landing page for a children's science museum" with moody editorial
// references), the brief wins on tone: energy, saturation and color mode. The
// references never set tone, imagery mood or content against the brief.

import { chroma } from "@/lib/intent/measure/color";
import type { ReferencePerception } from "./perceive";

export type ToneAxis = "energy" | "saturation" | "mode";

/** Whole word or phrase: not inside another word, not part of a hyphenated compound. */
const whole = (words: string[]) => `(?<![\\w-])(?:${words.join("|")})(?![\\w-])`;
const NOT_A_FEATURE = "(?!\\s+(?:toggle|switch|support|option|setting|button))";

/**
 * A tone word describes the DESIGN the person wants, never its audience, industry or product
 * ("a children's hospital", "a toy store", "a law firm", "a luxury hotel" state no tone).
 *
 * - `strong`: words that only ever describe a look or mood; matched anywhere in the prompt.
 * - `contextual`: words that also name subjects ("fun run", "severe weather", "neon sign",
 *   "elegant jewelry"); matched in a prompt only where they describe the design (see `toneSpans`).
 *
 * Every word matches whole, never inside a hyphenated compound ("third-party", "fun-run").
 * Reference vision labels describe the design already, so they match both lists bare.
 */
type Pole = { value: string; strong: string[]; contextual: string[] };
type Axis = { axis: ToneAxis; poles: [Pole, Pole] };

const AXES: Axis[] = [
  {
    axis: "energy",
    poles: [
      {
        value: "playful",
        strong: ["playful", "whimsical"],
        contextual: ["fun", "joyful", "cheerful", "lively", "energetic", "bubbly", "quirky", "festive", "loud"],
      },
      {
        value: "serious",
        // Vision labels for editorial references lean on restraint words, not just "moody".
        strong: ["moody", "somber", "sombre", "austere", "brooding", "understated", "restrained", "subdued", "muted mood", "editorial mood"],
        contextual: [
          "serious", "solemn", "severe", "stark", "dramatic", "noir", "gloomy", "melanchol(?:y|ic)", "refined", "elegant",
          "sophisticated", "quiet", "calm", "luxurious", "luxe", "formal", "contemplative", "cinematic", "high-fashion",
        ],
      },
    ],
  },
  {
    axis: "saturation",
    poles: [
      {
        value: "colorful",
        strong: ["bright colou?rs?", "bold colou?rs?", "multicolou?r(?:ed)?"],
        contextual: ["colou?rful", "vibrant", "vivid", "saturated", "rainbow", "neon"],
      },
      {
        value: "muted",
        strong: ["monochrome", "monochromatic", "desaturated", "greyscale", "grayscale", "neutral palette", "restrained palette"],
        contextual: ["muted", "black[- ]and[- ]white", "b&w"],
      },
    ],
  },
  {
    axis: "mode",
    poles: [
      // A "dark mode toggle" is a feature, not the page's mode.
      { value: "light", strong: [`light (?:mode|theme)${NOT_A_FEATURE}`, "light background", "white background", "airy"], contextual: [] },
      { value: "dark", strong: [`(?:dark|night) (?:mode|theme)${NOT_A_FEATURE}`, "dark background", "black background"], contextual: [] },
    ],
  },
];

/** Style words that may sit in a run of tone words without stating a tone themselves. */
const STYLE_WORDS = [
  "minimal", "minimalist", "clean", "modern", "friendly", "warm", "cool", "bold", "bright", "simple", "approachable",
  "professional", "corporate", "editorial", "crisp", "soft", "sleek", "polished", "light", "dark", "airy", "rounded",
  "organic", "retro", "vintage", "graphic", "expressive", "confident", "colou?red",
];
const INTENSIFIER = "(?:(?:very|really|super|more|extra|quite|slightly|deeply|truly|somewhat|fairly|pretty|so|a (?:bit|little))\\s+)?";
const TONE_WORD = whole([...AXES.flatMap(({ poles }) => poles.flatMap((p) => [...p.strong, ...p.contextual])), ...STYLE_WORDS]);
const SEPARATOR = "(?:\\s*,\\s*(?:(?:and|but|yet|or)\\s+)?|\\s+(?:(?:and|but|yet|or|&)\\s+)?)";
/** "playful", "fun and friendly", "a bit quiet, refined" */
const RUN = `${INTENSIFIER}${TONE_WORD}(?:${SEPARATOR}${INTENSIFIER}${TONE_WORD}){0,5}`;
const DESIGN_NOUN = whole([
  "feel", "look", "vibe", "tone", "aesthetic", "style", "design", "palette", "colou?rs?", "colou?r scheme", "mood", "energy",
  "atmosphere", "personality", "visuals?", "page", "site", "website", "landing[- ]page", "homepage", "home page", "layout",
  "theme", "ui", "interface", "screens?", "dashboard", "typography", "type", "illustrations?", "art direction", "treatment",
]);
const TONE_VERB =
  "(?:make (?:it|this|the (?:page|site|design))|keep (?:it|this)|(?:should|must|needs? to|has to|to) (?:be|feel|look|read|stay)|(?:it|that|which|this) (?:feels?|looks?|reads?)|feels?|looks?|(?:tone|vibe|mood|style|aesthetic|feel)\\s*(?::|is|should be))";
/**
 * Where a contextual word describes the design: before a design noun ("a fun, friendly landing
 * page", "a calm, minimal feel"), after a tone verb ("make it playful and loud", "tone: serious"),
 * or as a clause of its own ("Investor relations page, serious and corporate.").
 */
const TONE_CONTEXT = new RegExp(
  [
    `${RUN}\\s+${DESIGN_NOUN}`,
    `(?<![\\w-])${TONE_VERB}\\s+${RUN}`,
    `(?:^|[.;:!?,(\\u2014\\u2013]\\s*|\\s-\\s)${RUN}\\s*(?=[.;:!?,)\\u2014\\u2013]|\\s-\\s|$)`,
  ].join("|"),
  "gi",
);

const poleRegex = (words: string[]) => (words.length > 0 ? new RegExp(whole(words), "i") : null);
const POLES = AXES.map(({ axis, poles }) => ({
  axis,
  poles: poles.map((pole) => ({
    value: pole.value,
    strong: poleRegex(pole.strong),
    contextual: poleRegex(pole.contextual),
    any: poleRegex([...pole.strong, ...pole.contextual])!,
  })),
}));

export type ToneReading = Partial<Record<ToneAxis, string>>;

/** Asides about the references ("(the references are a moody magazine)") describe them, not the goal. */
function goalText(prompt: string): string {
  return prompt.replace(/\([^)]*\breferences?\b[^)]*\)/gi, " ").replace(/\b(the |my )?references? (are|is|look|feel)[^.;]*[.;]?/gi, " ");
}

/** The parts of the prompt where tone words describe the design. */
function toneSpans(text: string): string {
  return [...text.matchAll(TONE_CONTEXT)].map((match) => match[0]).join(" | ");
}

/**
 * The tone the prompt states, per axis. An axis that names both poles states nothing, and a
 * prompt that states no tone returns none: a missed tone is cheaper than a wrong HARD rule.
 */
export function readPromptTone(prompt: string): ToneReading & { words: string[] } {
  const text = goalText(prompt);
  const spans = toneSpans(text);
  const reading: ToneReading & { words: string[] } = { words: [] };
  for (const { axis, poles } of POLES) {
    const hits = poles.map((pole) => pole.strong?.exec(text)?.[0] ?? pole.contextual?.exec(spans)?.[0] ?? null);
    if (hits[0] && !hits[1]) {
      reading[axis] = poles[0].value;
      reading.words.push(hits[0].toLowerCase());
    } else if (hits[1] && !hits[0]) {
      reading[axis] = poles[1].value;
      reading.words.push(hits[1].toLowerCase());
    }
  }
  return reading;
}

/** Mean chroma of the swatches that are not background/text, weighted by area (OKLab). */
function accentChroma(perception: ReferencePerception): number | null {
  const swatches = perception.measured.palette?.swatches ?? [];
  if (swatches.length === 0) return null;
  const colored = swatches.filter((s) => s.role !== "background" && s.role !== "text");
  const pool = colored.length > 0 ? colored : swatches;
  const area = pool.reduce((sum, s) => sum + s.area, 0) || 1;
  return pool.reduce((sum, s) => sum + chroma(s.oklab) * s.area, 0) / area;
}

/** The tone the (non-muted) references show, by majority per axis. */
export function readReferenceTone(perceptions: ReferencePerception[]): ToneReading {
  const votes: Record<ToneAxis, Record<string, number>> = { energy: {}, saturation: {}, mode: {} };
  const vote = (axis: ToneAxis, value: string) => {
    votes[axis][value] = (votes[axis][value] ?? 0) + 1;
  };
  for (const perception of perceptions) {
    const moodText = perception.qualities
      .filter((q) => (q.dimension === "mood" || q.dimension === "color") && q.confidence >= 0.4)
      .map((q) => q.label)
      .join(" · ");
    for (const { axis, poles } of POLES) {
      if (axis === "mode") continue;
      const hit = poles.find((pole) => pole.any.test(moodText));
      if (hit) vote(axis, hit.value);
    }
    const c = accentChroma(perception);
    if (c !== null) vote("saturation", c < 0.06 ? "muted" : c > 0.12 ? "colorful" : "moderate");
    if (perception.mode === "dark" || perception.mode === "light") vote("mode", perception.mode);
  }
  const reading: ToneReading = {};
  for (const axis of Object.keys(votes) as ToneAxis[]) {
    const ranked = Object.entries(votes[axis]).sort((a, b) => b[1] - a[1]);
    if (ranked[0] && (!ranked[1] || ranked[0][1] > ranked[1][1])) reading[axis] = ranked[0][0];
  }
  return reading;
}

export type ToneConflict = { axis: ToneAxis; brief: string; references: string };

/** Axes where the prompt states one pole and the references show the other. */
export function detectToneConflicts(prompt: ToneReading, references: ToneReading): ToneConflict[] {
  const conflicts: ToneConflict[] = [];
  for (const { axis, poles } of AXES) {
    const said = prompt[axis];
    const shown = references[axis];
    if (!said || !shown || said === shown) continue;
    // "moderate" saturation does not contradict either pole.
    if (!poles.some((pole) => pole.value === shown)) continue;
    conflicts.push({ axis, brief: said, references: shown });
  }
  return conflicts;
}

/** The brief's tone as taste fields: what overrides the reference-derived profile. */
export function toneOverrides(conflicts: ToneConflict[], words: string[]) {
  const by = (axis: ToneAxis) => conflicts.find((c) => c.axis === axis)?.brief;
  return {
    energy: by("energy"),
    saturation: by("saturation"),
    mode: by("mode") as "light" | "dark" | undefined,
    words,
  };
}
