"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useUiExamples, type ExampleId } from "./ui-examples";
import css from "./choice-art.module.css";

/** How many ideas were passed over at each choice in the example project, first choice to last. */
const OVER = [3, 6, 8, 4, 2, 9, 5, 3, 10, 6, 2, 7, 4, 12, 8, 3, 5, 9, 2, 6, 11, 4, 3];
const KEPT = OVER.length;
const PASSED = OVER.reduce((sum, each) => sum + each, 0);

/** The choices you can open. `at` is the place in OVER, and each sits in the middle of a quarter of the drawing. */
const CHOICES: { id: ExampleId; name: string; at: number; ideas: [string, string, string]; asked: string; why: string }[] = [
  { id: "tempo", name: "Tempo", at: 2, ideas: ["Pads", "One wheel", "A rack"], asked: "I want to play it, not fill in a form", why: "You can play it without reading it" },
  { id: "levels", name: "Levels", at: 8, ideas: ["Faders", "Bubbles", "Bars"], asked: "Show me what’s loud before I read a number", why: "I can see the shape of the mix" },
  { id: "key", name: "Key", at: 14, ideas: ["One octave", "A circle", "A grid"], asked: "Let me find the key the way I play", why: "My hands already know a keyboard" },
  { id: "export", name: "Export", at: 20, ideas: ["A record", "A list", "Three tiles"], asked: "Make finishing feel like finishing", why: "It shows my loop, not a file type" },
];

const n = (value: number) => value.toFixed(1);

/** One blue line through every choice. At each one, a gray line leaves for every idea that was passed over. */
function draw(width: number, height: number) {
  const gap = width / (KEPT + 1);
  const spots = OVER.map((_, i) => ({
    x: gap * (i + 1),
    y: height * (0.5 + 0.13 * Math.sin(i * 0.62 + 0.4) + 0.05 * Math.sin(i * 1.7)),
  }));
  const stops = [{ x: 0, y: height * 0.52 }, ...spots, { x: width, y: spots.at(-1)!.y - height * 0.03 }];
  const kept = stops.map(({ x, y }, i) => {
    if (i === 0) return `M${n(x)} ${n(y)}`;
    const from = stops[i - 1]!;
    const middle = (from.x + x) / 2;
    return `C${n(middle)} ${n(from.y)} ${n(middle)} ${n(y)} ${n(x)} ${n(y)}`;
  }).join("");

  const passed = spots.map(({ x, y }, i) => Array.from({ length: OVER[i]! }, (_, k) => {
    const up = (k + i) % 2 === 0;
    const rank = (Math.floor(k / 2) + 1) / Math.ceil(OVER[i]! / 2);
    const room = (up ? y : height - y) - 10;
    const reach = room * (0.3 + 0.68 * rank * Math.min(1, 0.45 + OVER[i]! / 16));
    const endX = Math.min(width - 5, x + gap * (2.7 - 1.5 * rank) + gap * 0.35 * Math.sin(i * 3 + k));
    const endY = up ? y - reach : y + reach;
    return { x: n(endX), y: n(endY), path: `M${n(x)} ${n(y)}C${n(x + (endX - x) * 0.75)} ${n(y)} ${n(x + (endX - x) * 0.35)} ${n(endY)} ${n(endX)} ${n(endY)}` };
  }));
  return { width, height, spots, kept, passed };
}

const WIDE = draw(1200, 340);
const NARROW = draw(366, 230);

function Drawing({ art, open, className }: { art: ReturnType<typeof draw>; open: number; className?: string }) {
  const spot = art.spots[open]!;
  return (
    <svg viewBox={`0 0 ${art.width} ${art.height}`} aria-hidden="true" className={cn(css.art, className)}>
      {art.passed.map((lines, i) => (
        <g key={i} className={cn(css.passed, i === open && css.open)}>
          {lines.map(({ x, y, path }) => (
            <g key={path}>
              <path d={path} />
              <circle cx={x} cy={y} r={art.width > 600 ? 2.5 : 1.5} />
            </g>
          ))}
        </g>
      ))}
      <path d={`M${n(spot.x)} ${n(spot.y)}V${art.height}`} className={css.drop} />
      <path d={art.kept} className={css.kept} />
      {CHOICES.map(({ at }) => (
        <circle key={at} cx={n(art.spots[at]!.x)} cy={n(art.spots[at]!.y)} r={at === open ? 7 : 5} className={cn(css.spot, at === open && css.on)} />
      ))}
    </svg>
  );
}

/** A project's choices as a drawing, with the interface behind four of them to try. */
export function ChoiceArt({ children }: { children: ReactNode }) {
  const [id, setId] = useState<ExampleId>("levels");
  const example = useUiExamples();
  const choice = CHOICES.find((each) => each.id === id)!;
  const earlier = OVER[choice.at]! - 2;

  return (
    <figure aria-label="An example project’s choices" className="overflow-hidden rounded-sheet bg-shell-surface shadow-shell-panel">
      <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4 px-5 pt-7 lg:px-10 lg:pt-10">
        {children}
        <ul className="flex gap-6 text-[13px] leading-5 text-shell-secondary" aria-label="What the lines mean">
          <li className={cn(css.key, css.keyKept)}>{KEPT} kept</li>
          <li className={css.key}>{PASSED} passed over</li>
        </ul>
      </div>

      <Drawing art={WIDE} open={choice.at} className="hidden sm:block" />
      <Drawing art={NARROW} open={choice.at} className="sm:hidden" />

      <div role="radiogroup" aria-label="Open a choice" className={css.tabs}>
        {CHOICES.map((each) => (
          <label key={each.id}>
            <input type="radio" name="choice" checked={each.id === id} onChange={() => setId(each.id)} />
            <span>{each.name}</span>
          </label>
        ))}
      </div>

      <div className="px-3 pb-7 pt-4 lg:px-10 lg:pb-10 lg:pt-6">
        <ul className={css.examples} key={id}>
          {choice.ideas.map((name, i) => (
            <li key={name}>
              <div role="group" aria-label={`${name}, ${i === 0 ? "kept" : "passed over"}`} className={cn(css.example, i === 0 && css.winner)}>
                {example(id, i)}
              </div>
              <p className="mt-3 flex justify-between gap-3 px-1 text-[14px] leading-5">
                <span className="font-medium text-shell-text">{name}</span>
                <span className={i === 0 ? "text-accent-text" : "text-shell-secondary"}>{i === 0 ? "Kept" : "Passed over"}</span>
              </p>
            </li>
          ))}
        </ul>
        <dl aria-live="polite" className="mt-8 grid gap-5 px-2 text-[15px] leading-[1.5] md:grid-cols-3 md:gap-6 lg:px-1">
          {([["You asked", choice.asked], ["Why", choice.why], ["Also passed over", `${earlier} ideas from earlier rounds`]] as const).map(([term, words]) => (
            <div key={term}>
              <dt className="text-[13px] text-shell-secondary">{term}</dt>
              <dd className="mt-1 text-pretty">{words}</dd>
            </div>
          ))}
        </dl>
        <figcaption className="mt-8 px-2 text-[13px] leading-5 text-shell-secondary lg:px-1">
          A made-up example. Each gray line is an idea that was passed over.{id !== "tempo" && " Change one version and the others follow."}
        </figcaption>
      </div>
    </figure>
  );
}
