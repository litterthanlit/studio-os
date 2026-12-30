import { toCss, type Spring } from "./spring";
import { surfaceRadius, type Dial, type Locked } from "./tokens";
import type { Material } from "./deal";

export const LIMITS = {
  /** The instant tween, in ms. */
  instantMs: 240,
  /** A spring's visual time, in ms. */
  springMs: 350,
  /** The time a spring takes to settle, in ms. */
  settleMs: 600,
  /** The expressive bounce cap in every world but Flat. Responsive is exactly 0. bounceCap(world) gives each world's. */
  bounce: 0.12,
  /** Exits run at this fraction of the visual time. */
  exit: 0.75,
  /** --matter-radius-control in px. The surface is this plus the 4px inset. */
  control: 4,
} as const;

/**
 * The expressive bounce cap, per world. Flat and Matte bounce more ("0.28 at 350ms, no bounce on small moves looks good"); every other world keeps 0.12. Responsive is exactly 0 in all.
 */
export const EXPRESSIVE_BOUNCE: Record<Material, number> = {
  press: LIMITS.bounce,
  flat: 0.28,
  device: LIMITS.bounce,
  plain: LIMITS.bounce,
  rack: LIMITS.bounce,
  heat: LIMITS.bounce,
  /* Matte shares Flat's motion, so it shares Flat's cap. */
  matte: 0.28,
};

/** The expressive bounce cap for a world (Press's when none is given). */
export const bounceCap = (material: Material = "press") => EXPRESSIVE_BOUNCE[material];

export type RuleRow = { ok: boolean; text: string };

/** The sans the Playground shows, beside the one tokens.css locks. */
export type TypeChoice = { name: string; stack: string; locked: string };

const ms = (v: number) => `${Math.round(v)}ms`;
const sec = (v: number) => ms(v * 1000);
const num = (v: number) => String(+v.toFixed(2));

/** The settle time of each spring, in ms (the value for --matter-dur-responsive and --matter-dur-expressive). */
export function settleTimes(dial: Dial) {
  return { responsive: toCss(dial.responsive).duration, expressive: toCss(dial.expressive).duration };
}

/** What an exit lasts in ms for each tier: round(visual time x exit), as Matter UI's check derives it. */
export function exitTimes(dial: Dial) {
  const round = (t: number) => Math.round(Math.round(t * 1000) * dial.exit);
  return { responsive: round(dial.responsive.time), expressive: round(dial.expressive.time) };
}

/** One row per hard rule, in the order Matter UI's check reads them, against the world's own bounce cap. */
export function checkRules(dial: Dial, material: Material = "press"): RuleRow[] {
  const settle = settleTimes(dial);
  const cap = bounceCap(material);
  return [
    {
      ok: dial.instant <= LIMITS.instantMs,
      text: `Instant tween at most ${LIMITS.instantMs}ms: ${ms(dial.instant)}`,
    },
    {
      ok: Math.round(Math.max(dial.responsive.time, dial.expressive.time) * 1000) <= LIMITS.springMs,
      text: `Spring visual time at most ${LIMITS.springMs}ms: responsive ${sec(dial.responsive.time)}, expressive ${sec(dial.expressive.time)}`,
    },
    {
      ok: Math.max(settle.responsive, settle.expressive) <= LIMITS.settleMs,
      text: `Settle at most ${LIMITS.settleMs}ms: responsive ${ms(settle.responsive)}, expressive ${ms(settle.expressive)}`,
    },
    {
      ok: dial.responsive.bounce === 0,
      text: `Responsive bounce is 0: ${num(dial.responsive.bounce)}`,
    },
    {
      ok: dial.expressive.bounce <= cap,
      text: `Expressive bounce at most ${cap}: ${num(dial.expressive.bounce)}`,
    },
    {
      ok: dial.exit === LIMITS.exit,
      text: `Exits run at ${LIMITS.exit}x the spring time, as a tween that never bounces: ${num(dial.exit)}x`,
    },
  ];
}

/** The two spring tiers. Instant is a tween, so it has no spring to check. */
export type SpringTier = "responsive" | "expressive";

/** One spring against its tier in a world: the visual time, the settle and the bounce, the rows checkRules reads for that tier. */
export function springRules(spring: Spring, tier: SpringTier, material: Material = "press"): RuleRow[] {
  const cap = bounceCap(material);
  const settle = toCss(spring).duration;
  return [
    {
      ok: Math.round(spring.time * 1000) <= LIMITS.springMs,
      text: `Visual time at most ${LIMITS.springMs}ms: ${sec(spring.time)}`,
    },
    {
      ok: settle <= LIMITS.settleMs,
      text: `Settles within ${LIMITS.settleMs}ms: ${ms(settle)}`,
    },
    tier === "responsive"
      ? { ok: spring.bounce === 0, text: `No bounce on the responsive tier: ${num(spring.bounce)}` }
      : { ok: spring.bounce <= cap, text: `Bounce at most ${cap}: ${num(spring.bounce)}` },
  ];
}

/**
 * The pill: half the tallest control (lg, 56), so every control on the scale rounds fully. Not 9999px: large
 * boxes on the control radius (a code block, a popover's inner area) would turn into stadiums and clip their text.
 */
export const PILL = 28;
/** The Customize panel's radius choices: the Playground's steps, then the pill. */
export const SHAPES = [0, 2, 4, 6, PILL] as const;
/** The surface radius for a control radius. A pill has no concentric surface, so cards and panels take 16px with it. */
export const shapeSurface = (control: number) => (control === PILL ? 16 : surfaceRadius(control));
/** A control radius in words: "Square", "4px", "Pill". */
export const shapeName = (control: number) => (control === 0 ? "Square" : control === PILL ? "Pill" : `${control}px`);

/** --matter-radius-pill in px: avatars and icon-only buttons. Not PILL, the Customize panel's pill for controls. */
export const RADIUS_PILL = 999;

/**
 * R9's exception (Nick, 2026-11-17: "all yes"): Device nests the components repo's em radii, in em of the part's own
 * size, so a part scales as one piece. Only Device takes them; check 7 holds tokens.css's --matter-radius-plate, -well, -key and
 * -chip to these values, in Device's block alone, and npm run test:rules to this table.
 */
export const DEVICE_RADII_EM = { plate: 1.25, well: 1.05, key: 0.7, chip: 0.4 } as const;

/**
 * One component corner (check 7): 0, the control radius, the surface radius or the pill. Under Device (`world`
 * "device", with `em`, the part's font size in px) the four em radii at that size fit too, within half a pixel; in any
 * other world they are off the scale.
 */
export function cornerRule(px: number, subject: string, at?: { world?: Material; em?: number; control?: number; surface?: number }): RuleRow {
  const control = at?.control ?? LIMITS.control;
  const surface = at?.surface ?? surfaceRadius(control);
  const device = at?.world === "device" && at.em ? Object.entries(DEVICE_RADII_EM).find(([, e]) => Math.abs(e * at.em! - px) <= 0.5) : undefined;
  const scale = px === 0 || px === control || px === surface || px === RADIUS_PILL;
  return {
    ok: scale || !!device,
    text:
      at?.world === "device"
        ? `${subject} on Device's corners, 0, ${control}px, ${surface}px, the pill or its em radii (${Object.values(DEVICE_RADII_EM).join(", ")}em): ${device ? `${device[1]}em, the ${device[0]}` : px === RADIUS_PILL ? "the pill" : `${px}px`}`
        : `${subject} on Matter UI's corners, 0, ${control}px, ${surface}px or the pill: ${px === RADIUS_PILL ? "the pill" : `${px}px`}`,
  };
}

/** The spacing scale: each step in px, with its token. */
export const SPACE_SCALE = [
  [4, "--matter-space-1"],
  [8, "--matter-space-2"],
  [12, "--matter-space-3"],
  [16, "--matter-space-4"],
  [24, "--matter-space-6"],
  [32, "--matter-space-8"],
  [48, "--matter-space-12"],
  [64, "--matter-space-16"],
  [96, "--matter-space-24"],
  [128, "--matter-space-32"],
  [160, "--matter-space-40"],
] as const;

/** One space (R9): none, or a step on the scale. Off it, the row names the steps on either side. */
export function spaceRule(px: number, subject: string): RuleRow {
  const text = `${subject} on the spacing scale: ${px}px`;
  if (px === 0 || SPACE_SCALE.some(([step]) => step === px)) return { ok: true, text };
  const below = SPACE_SCALE.filter(([step]) => step < px).pop();
  const above = SPACE_SCALE.find(([step]) => step > px);
  const near = [below, above].flatMap((s) => (s ? [`${s[0]}px`] : [])).join(" or ");
  return { ok: false, text: `${text}, use ${near}` };
}

/** The radius rule (check 7). */
export function shapeRule(radius: number): RuleRow {
  const now = radius === PILL ? "pill controls" : `${radius}px controls`;
  return {
    ok: radius === LIMITS.control,
    text: `Controls ${LIMITS.control}px, surfaces ${surfaceRadius(LIMITS.control)}px, pills unchanged: ${now}, ${shapeSurface(radius)}px surfaces`,
  };
}

/** The Type decision: the sans is the face tokens.css sets. */
export function typeRule(type: TypeChoice): RuleRow {
  return { ok: type.name === type.locked, text: `The sans is ${type.locked}, with Geist Mono for code and data: ${type.name}` };
}

/** Every value that is not the locked one, in words. Empty when the dial matches the tokens. */
export function diffFromLocked(dial: Dial, locked: Locked): string[] {
  const out: string[] = [];
  const d = locked.dial;
  const add = (label: string, now: string, was: string) => now !== was && out.push(`${label} ${was} → ${now}`);
  add("Instant", ms(dial.instant), ms(d.instant));
  add("Responsive time", sec(dial.responsive.time), sec(d.responsive.time));
  add("Responsive bounce", num(dial.responsive.bounce), num(d.responsive.bounce));
  add("Expressive time", sec(dial.expressive.time), sec(d.expressive.time));
  add("Expressive bounce", num(dial.expressive.bounce), num(d.expressive.bounce));
  add("Stagger", ms(dial.stagger), ms(d.stagger));
  add("Travel", `${dial.travel}px`, `${d.travel}px`);
  add("Exit", `${num(dial.exit)}x`, `${num(d.exit)}x`);
  return out;
}

/** The tokens.css lines for this dial, ready to paste. Passes Matter UI's check when checkRules is all ok. */
export function tokensSnippet(dial: Dial): string {
  const r = toCss(dial.responsive);
  const e = toCss(dial.expressive);
  const exit = exitTimes(dial);
  return [
    `/* Motion, from the Matter UI Playground. Springs are time + bounce:`,
    `   Motion visualDuration + bounce, Framer Time + Bounce. */`,
    `--matter-dur-instant: ${Math.round(dial.instant)}ms;`,
    `--matter-spring-responsive: ${Math.round(dial.responsive.time * 1000)}ms ${num(dial.responsive.bounce)};`,
    `--matter-dur-responsive: ${r.duration}ms;`,
    `--matter-ease-responsive: ${r.easing};`,
    `--matter-spring-expressive: ${Math.round(dial.expressive.time * 1000)}ms ${num(dial.expressive.bounce)};`,
    `--matter-dur-expressive: ${e.duration}ms;`,
    `--matter-ease-expressive: ${e.easing};`,
    `--matter-exit: ${num(dial.exit)};`,
    `--matter-dur-exit-responsive: ${exit.responsive}ms;`,
    `--matter-dur-exit-expressive: ${exit.expressive}ms;`,
    `--matter-stagger: ${Math.round(dial.stagger)}ms;`,
    `--matter-travel: ${dial.travel}px;`,
  ].join("\n");
}

/** The tokens.css lines for the Customize panel's choices: only what differs from the locked values. */
export function customizeSnippet(radius: number, lockedRadius: number, type: TypeChoice): string {
  const out: string[] = [];
  if (type.name !== type.locked) out.push(`/* Type: every world sets this face in place of its own; sizes, weights by role and tracking stay as they are. */`, `--matter-font-choice: ${type.stack};`);
  if (radius !== lockedRadius) {
    if (out.length) out.push(``);
    const note = radius === PILL ? `/* Shape: pill controls (28px is half the 56px lg control); surfaces take 16px, since a pill has no concentric surface. */` : `/* Shape: surfaces are controls plus the 4px inset. */`;
    out.push(note, `--matter-radius-control: ${radius}px;`, `--matter-radius-surface: ${shapeSurface(radius)}px;`);
  }
  return out.join("\n");
}
