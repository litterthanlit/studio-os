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

/**
 * A tone word describes the DESIGN the person wants, never its audience, industry or product
 * ("a children's hospital", "a toy store", "a law firm", "a luxury hotel" state no tone).
 *
 * - `strong`: words that only ever describe a look or mood. They count wherever they are not
 *   directly attached to a subject noun ("Go monochrome", "something whimsical for a cafe"),
 *   but not in "a monochrome laser printer" or "brooding hens".
 * - `contextual`: words that also describe subjects ("fun facts", "severe weather", "neon sign",
 *   "rooms are calm, quiet and clean"). They count only where they describe the design (see
 *   `hasDesignContext`).
 *
 * The prompt is read as tokens, so a word never matches inside a hyphenated compound
 * ("third-party", "fun-run") or a possessive ("Moody's"), and a capitalised word that reads as
 * a name ("Playful Pets", "Calm Screens:", "Whimsical, the diagramming tool") is not a tone.
 * Reference vision labels describe the design already, so they match both lists bare.
 * A missed tone is cheaper than a wrong HARD rule: when in doubt, read no tone.
 */
type Pole = { value: string; strong: string[]; contextual: string[] };
type Axis = { axis: ToneAxis; poles: [Pole, Pole] };

const colorWords = (prefix: string) => ["color", "colors", "colour", "colours"].map((word) => `${prefix} ${word}`);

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
          "serious", "solemn", "severe", "stark", "dramatic", "noir", "gloomy", "melancholy", "melancholic", "refined", "elegant",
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
        strong: [...colorWords("bright"), ...colorWords("bold"), "multicolor", "multicolour", "multicolored", "multicoloured"],
        contextual: ["colorful", "colourful", "vibrant", "vivid", "saturated", "rainbow", "neon"],
      },
      {
        value: "muted",
        strong: ["monochrome", "monochromatic", "desaturated", "greyscale", "grayscale", "neutral palette", "restrained palette"],
        contextual: ["muted", "black-and-white", "black and white", "b&w"],
      },
    ],
  },
  {
    axis: "mode",
    poles: [
      { value: "light", strong: ["light mode", "light theme", "light background", "white background", "airy"], contextual: [] },
      { value: "dark", strong: ["dark mode", "dark theme", "night mode", "night theme", "dark background", "black background"], contextual: [] },
    ],
  },
];

/** Style words that may sit in a run of tone words without stating a tone themselves. */
const STYLE_WORDS = [
  "minimal", "minimalist", "clean", "modern", "friendly", "warm", "cool", "bold", "bright", "simple", "approachable",
  "professional", "corporate", "editorial", "crisp", "soft", "sleek", "polished", "light", "dark", "rounded", "organic",
  "retro", "vintage", "graphic", "expressive", "confident", "colored", "coloured", "cyberpunk", "brutalist", "futuristic",
  "maximalist", "grunge", "punk", "y2k", "art-deco", "bauhaus", "swiss",
];
/** Nouns that name the design itself, so an adjective right before one describes the design. */
const DESIGN_NOUNS = [
  "feel", "look", "look and feel", "vibe", "vibes", "tone", "aesthetic", "style", "design", "palette", "color", "colors", "colour",
  "colours", "color scheme", "colour scheme", "hue", "hues", "mood", "energy", "atmosphere", "personality", "visual", "visuals",
  "page", "pages", "site", "website", "landing page", "landing-page", "homepage", "home page", "layout", "theme", "ui", "interface",
  "screen", "screens", "dashboard", "typography", "type", "illustration", "illustrations", "art direction", "treatment",
  "portfolio", "poster", "onboarding", "hero",
];
const INTENSIFIERS = ["very", "really", "super", "more", "extra", "quite", "slightly", "deeply", "truly", "somewhat", "fairly", "pretty", "so", "a bit", "a little"];
const SEPARATORS = new Set([",", "and", "or", "but", "yet", "&"]);
const NEGATIONS = new Set(["not", "no", "never", "without", "less", "nothing", "avoid"]);
/** Words that may follow a strong tone word without making it a subject's attribute. */
const FUNCTION_WORDS = new Set([
  "for", "and", "or", "but", "with", "to", "in", "on", "at", "of", "yet", "than", "as", "by", "from", "so", "while", "without",
  "nothing", "everywhere", "throughout", "overall", "please", "too", "enough", "that", "which", "feel", "look", "vibe",
]);
const SENTENCE_END = new Set([".", "!", "?", ";"]);
/** A mode phrase is a feature or a subject here, not the page's mode. */
const MODE_FEATURE_AFTER = new Set(["toggle", "switch", "support", "option", "options", "setting", "settings", "button", "preference", "preferences"]);
const MODE_FEATURE_BEFORE = new Set(["configure", "add", "adds", "enable", "enables", "support", "supports", "toggle", "offer", "offers", "on", "against", "over", "for"]);
/** "make it", "it should feel", "the page should look", "keep it", "tone:" */
const MAKE_VERBS = new Set(["make", "keep", "making", "keeping", "go"]);
const SUBJECT_WORDS = new Set(["it", "this", "everything"]);
const MODALS = new Set(["should", "must", "needs", "need", "has", "have", "will", "would", "could", "can", "to", "ought"]);
const LINKING_VERBS = new Set(["be", "feel", "look", "seem", "read", "stay", "feels", "looks", "seems", "reads", "is", "remain", "remains"]);

type Unit =
  | { kind: "tone"; text: string; axis: ToneAxis; pole: string; strong: boolean; name: boolean; start: number; end: number }
  | { kind: "style" | "noun" | "intensifier" | "word" | "punct"; text: string; start: number; end: number };

const LEXICON = new Map<string, Omit<Extract<Unit, { kind: "tone" }>, "text" | "name" | "start" | "end"> | { kind: "style" | "noun" | "intensifier" }>();
for (const { axis, poles } of AXES) {
  for (const pole of poles) {
    for (const word of pole.strong) LEXICON.set(word, { kind: "tone", axis, pole: pole.value, strong: true });
    for (const word of pole.contextual) LEXICON.set(word, { kind: "tone", axis, pole: pole.value, strong: false });
  }
}
for (const word of STYLE_WORDS) if (!LEXICON.has(word)) LEXICON.set(word, { kind: "style" });
for (const word of DESIGN_NOUNS) if (!LEXICON.has(word)) LEXICON.set(word, { kind: "noun" });
for (const word of INTENSIFIERS) LEXICON.set(word, { kind: "intensifier" });
const LONGEST_PHRASE = Math.max(...[...LEXICON.keys()].map((key) => key.split(" ").length));

type Token = { raw: string; lower: string; punct: boolean };

/** Words keep inner hyphens and apostrophes ("third-party", "moody's"); punctuation is its own token. */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.replace(/\bb&w\b/gi, "black-and-white").matchAll(/[A-Za-z0-9]+(?:['\u2019-][A-Za-z0-9]+)*['\u2019]?|[.!?;:,()&\u2014\u2013"]/g)) {
    const raw = match[0];
    tokens.push({ raw, lower: raw.toLowerCase().replace(/\u2019/g, "'"), punct: !/[A-Za-z0-9]/.test(raw) });
  }
  return tokens;
}

/** A capitalised tone word that is not sentence-initial, or is followed by another capitalised word, is a name. */
function readsAsName(tokens: Token[], start: number, end: number, allCaps: boolean): boolean {
  if (allCaps || !/^[A-Z]/.test(tokens[start]!.raw)) return false;
  const previous = tokens[start - 1];
  const sentenceInitial = !previous || [".", "!", "?", ";", ":", "(", "\u2014", "\u2013", "\""].includes(previous.raw);
  const next = tokens[end];
  return !sentenceInitial || Boolean(next && !next.punct && /^[A-Z]/.test(next.raw));
}

function toUnits(text: string): Unit[] {
  const tokens = tokenize(text);
  const allCaps = text === text.toUpperCase();
  const units: Unit[] = [];
  for (let i = 0; i < tokens.length; ) {
    let matched = false;
    for (let length = Math.min(LONGEST_PHRASE, tokens.length - i); length >= 1 && !matched; length--) {
      const phrase = tokens.slice(i, i + length).map((t) => t.lower).join(" ");
      const entry = LEXICON.get(phrase);
      if (!entry) continue;
      const textOf = tokens.slice(i, i + length).map((t) => t.raw).join(" ");
      units.push(entry.kind === "tone"
        ? { ...entry, text: textOf, name: readsAsName(tokens, i, i + length, allCaps), start: i, end: i + length }
        : { kind: entry.kind, text: textOf, start: i, end: i + length });
      i += length;
      matched = true;
    }
    if (matched) continue;
    const token = tokens[i]!;
    const styled = /-(style|styled|like|inspired|esque)$/.test(token.lower);
    units.push({ kind: token.punct ? "punct" : styled ? "style" : "word", text: token.raw, start: i, end: i + 1 });
    i += 1;
  }
  return units;
}

const lower = (unit: Unit | undefined) => unit?.text.toLowerCase() ?? "";
const isToneWord = (unit: Unit | undefined) => unit?.kind === "tone" && !unit.name;

type Run = { from: number; to: number; unknowns: number };

/**
 * A run of tone and style words ("fun and friendly", "a bit quiet, refined", "cheerful and
 * inviting"): one unknown word is allowed after an explicit separator. It holds at least one tone word.
 */
function runAt(units: Unit[], from: number): Run | null {
  let i = from;
  let unknowns = 0;
  let last = -1;
  let separated = false;
  for (;;) {
    while (units[i]?.kind === "intensifier") i++;
    const unit = units[i];
    if (isToneWord(unit) || unit?.kind === "style") last = i;
    else if (separated && unknowns === 0 && unit?.kind === "word" && !SEPARATORS.has(lower(unit)) && !NEGATIONS.has(lower(unit)) && !FUNCTION_WORDS.has(lower(unit)) && last >= 0) {
      unknowns++;
      last = i;
    } else break;
    i++;
    separated = false;
    // ", and" / "and" / "," between words
    while (units[i] && SEPARATORS.has(lower(units[i]))) {
      i++;
      separated = true;
    }
  }
  if (last < 0) return null;
  for (let k = from; k <= last; k++) if (isToneWord(units[k])) return { from, to: last, unknowns };
  return null;
}

/** "make it", "keep it", "it should feel", "the page should look", "make the colors", "tone:", "something" */
function toneVerbBefore(units: Unit[], at: number): boolean {
  const words = units.slice(Math.max(0, at - 6), at).map(lower);
  const n = words.length;
  if (["something", "anything"].includes(words[n - 1]!)) return true;
  // "tone:", "vibe:" (a design noun and a colon)
  if (words[n - 1] === ":" && units[at - 2]?.kind === "noun") return true;
  // The subject: "it", "this", or "the <design noun>".
  const subjectEnd = (k: number) => SUBJECT_WORDS.has(words[k]!) || (units[at - n + k]?.kind === "noun" && ["the", "whole", "overall", "entire"].includes(words[k - 1] ?? ""));
  // make/keep <subject> [feel|look|be]
  for (let k = n - 1; k >= Math.max(1, n - 2); k--) {
    if (k < n - 1 && !LINKING_VERBS.has(words[n - 1]!)) break;
    if (subjectEnd(k) && MAKE_VERBS.has(words[k - (units[at - n + k]?.kind === "noun" ? 2 : 1)] ?? "")) return true;
  }
  // <subject> [modal [to]] <linking verb>
  if (!LINKING_VERBS.has(words[n - 1]!)) return false;
  let k = n - 2;
  while (k >= 0 && MODALS.has(words[k]!) && k >= n - 4) k--;
  return k >= 0 && subjectEnd(k);
}

function isSentenceBoundary(unit: Unit | undefined): boolean {
  return !unit || (unit.kind === "punct" && SENTENCE_END.has(unit.text));
}

/**
 * Where a run describes the design: before a design noun ("a calm, minimal feel"), after a tone
 * verb whose subject is the design ("make it playful and loud", "it should look calm"), as a whole
 * sentence of tone words ("Fun!", "Minimal and serious."), or after "<design noun>," to the end of
 * the sentence ("Landing page, very elegant."). A list after a label ("Features: fast, quiet") or
 * about the subject ("rooms are calm, quiet") is not a brief.
 */
function hasDesignContext(units: Unit[], run: Run): boolean {
  let start = run.from;
  while (start > 0 && units[start - 1]?.kind === "intensifier") start--;
  if (units[run.to + 1]?.kind === "noun") return true;
  if (toneVerbBefore(units, start)) return true;
  if (run.unknowns > 0 || !isSentenceBoundary(units[run.to + 1])) return false;
  if (isSentenceBoundary(units[start - 1])) return true;
  return lower(units[start - 1]) === "," && units[start - 2]?.kind === "noun";
}

/** A strong word counts unless a subject noun follows it ("monochrome laser printer"). */
function strongStandsAlone(units: Unit[], at: number): boolean {
  const next = units[at + 1];
  return !next || next.kind !== "word" || FUNCTION_WORDS.has(lower(next));
}

function negated(units: Unit[], at: number): boolean {
  let k = at - 1;
  while (k >= 0 && units[k]?.kind === "intensifier") k--;
  return NEGATIONS.has(lower(units[k]));
}

/** "a dark mode toggle", "text on a dark background", "configure light mode and dark mode" */
function modeIsAFeature(units: Unit[], at: number): boolean {
  if (MODE_FEATURE_AFTER.has(lower(units[at + 1]))) return true;
  let k = at - 1;
  if (["a", "an", "the"].includes(lower(units[k]))) k--;
  if (MODE_FEATURE_BEFORE.has(lower(units[k]))) return true;
  const listed = units[k - 1];
  return ["and", "or", ","].includes(lower(units[k])) && listed?.kind === "tone" && listed.axis === "mode" && modeIsAFeature(units, k - 1);
}

export type ToneReading = Partial<Record<ToneAxis, string>>;

/** Asides about the references ("(the references are a moody magazine)") describe them, not the goal. */
function goalText(prompt: string): string {
  return prompt
    .replace(/\([^()]{0,400}\)/g, (aside) => (/\breferences?\b/i.test(aside) ? " " : aside))
    .replace(/\b(the |my )?references? (are|is|look|feel)[^.;]*[.;]?/gi, " ");
}

/** The tone words the prompt uses to describe the design, in order. */
function statedToneWords(prompt: string): Array<Extract<Unit, { kind: "tone" }>> {
  const units = toUnits(goalText(prompt));
  const stated = new Set<number>();
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]!;
    if (unit.kind !== "tone" || unit.name || negated(units, i)) continue;
    if (unit.axis === "mode") {
      if (!modeIsAFeature(units, i)) stated.add(i);
    } else if (unit.strong && strongStandsAlone(units, i)) stated.add(i);
  }
  for (let i = 0; i < units.length; i++) {
    if ((i > 0 && (isToneWord(units[i - 1]) || units[i - 1]!.kind === "style" || units[i - 1]!.kind === "intensifier"))) continue;
    const run = runAt(units, i);
    if (!run) continue;
    if (hasDesignContext(units, run)) {
      for (let k = run.from; k <= run.to; k++) if (isToneWord(units[k]) && !negated(units, k)) stated.add(k);
    }
    i = run.to;
  }
  return [...stated].sort((a, b) => a - b).map((i) => units[i] as Extract<Unit, { kind: "tone" }>);
}

/**
 * The tone the prompt states, per axis. An axis that names both poles states nothing, and a
 * prompt that states no tone returns none: a missed tone is cheaper than a wrong HARD rule.
 */
export function readPromptTone(prompt: string): ToneReading & { words: string[] } {
  const stated = statedToneWords(prompt);
  const reading: ToneReading & { words: string[] } = { words: [] };
  for (const { axis } of AXES) {
    const hits = stated.filter((unit) => unit.axis === axis);
    const poles = new Set(hits.map((unit) => unit.pole));
    if (poles.size !== 1) continue;
    reading[axis] = hits[0]!.pole;
    reading.words.push(hits[0]!.text.toLowerCase());
  }
  return reading;
}

/** Reference vision labels describe the design: every tone word counts, matched whole. */
const escape = (phrase: string) => phrase.replace(/[.*+?^${}()|[\]\\&]/g, "\\$&").replace(/ /g, "[\\s-]+");
const POLES = AXES.map(({ axis, poles }) => ({
  axis,
  poles: poles.map((pole) => ({
    value: pole.value,
    any: new RegExp(`(?<![\\w-])(?:${[...pole.strong, ...pole.contextual].map(escape).join("|")})(?![\\w-])`, "i"),
  })),
}));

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
