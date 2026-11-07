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

type Pole = { value: string; words: RegExp };
type Axis = { axis: ToneAxis; poles: [Pole, Pole] };

const AXES: Axis[] = [
  {
    axis: "energy",
    poles: [
      { value: "playful", words: /\b(playful|fun|whimsical|joyful|cheerful|lively|energetic|bubbly|quirky|kids?|children'?s?|toy|party|festive)\b/i },
      // Vision labels for editorial references lean on restraint words, not just "moody".
      { value: "serious", words: /\b(moody|somber|sombre|serious|austere|brooding|melanchol\w*|solemn|severe|stark|dramatic|noir|gloomy|refined|elegant|sophisticated|understated|restrained|quiet|subdued|muted mood|luxur\w*|formal|contemplative|cinematic|high-fashion|editorial mood)\b/i },
    ],
  },
  {
    axis: "saturation",
    poles: [
      { value: "colorful", words: /\b(colou?rful|vibrant|vivid|saturated|bright colou?rs?|rainbow|neon|bold colou?rs?|multicolou?r(ed)?)\b/i },
      { value: "muted", words: /\b(muted|monochrome|monochromatic|desaturated|greyscale|grayscale|black[- ]and[- ]white|b&w|neutral palette|restrained palette)\b/i },
    ],
  },
  {
    axis: "mode",
    poles: [
      { value: "light", words: /\b(light mode|light theme|light background|white background|airy|bright and airy)\b/i },
      { value: "dark", words: /\b(dark mode|dark theme|dark background|black background|night mode)\b/i },
    ],
  },
];

export type ToneReading = Partial<Record<ToneAxis, string>>;

/** Asides about the references ("(the references are a moody magazine)") describe them, not the goal. */
function goalText(prompt: string): string {
  return prompt.replace(/\([^)]*\breferences?\b[^)]*\)/gi, " ").replace(/\b(the |my )?references? (are|is|look|feel)[^.;]*[.;]?/gi, " ");
}

/** The tone the prompt states, per axis. An axis that names both poles states nothing. */
export function readPromptTone(prompt: string): ToneReading & { words: string[] } {
  const text = goalText(prompt);
  const reading: ToneReading & { words: string[] } = { words: [] };
  for (const { axis, poles } of AXES) {
    const hits = poles.map((pole) => text.match(pole.words)?.[0] ?? null);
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
    for (const { axis, poles } of AXES) {
      if (axis === "mode") continue;
      const hit = poles.find((pole) => pole.words.test(moodText));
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
