"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useUiExamples, type ExampleId } from "./ui-examples";
import css from "./choices.module.css";

const CHOICES: { id: ExampleId; name: string; ideas: [string, string, string]; asked: string; why: string }[] = [
  { id: "year", name: "The years", ideas: ["Rings", "Slider", "Grid"], asked: "Let me pick a year without a menu", why: "It looks like the piece it controls" },
  { id: "day", name: "A day", ideas: ["Clock", "Curve", "Table"], asked: "Show one day the way it felt", why: "Night is at the bottom, so I see it at once" },
  { id: "warmth", name: "The colors", ideas: ["Hours", "Ramp", "Swatches"], asked: "Explain the colors without a legend", why: "It shows what is common and what is rare" },
  { id: "shape", name: "The shape", ideas: ["Galaxy", "Climb", "Calendar"], asked: "I want to feel the years turn, not read a chart", why: "Winter and summer face each other" },
];

/** What was asked, kept and passed over at four points in a project, with the versions there to try. */
export function Choices({ children }: { children: ReactNode }) {
  const [id, setId] = useState<ExampleId>("year");
  const example = useUiExamples();
  const choice = CHOICES.find((each) => each.id === id)!;

  return (
    <figure aria-label="Four choices from an example project" className="overflow-hidden rounded-sheet bg-shell-surface px-3 pb-7 pt-7 shadow-shell-panel lg:px-10 lg:py-10">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-7 px-2 lg:px-0">
        {children}
        <div role="radiogroup" aria-label="Open a choice" className={css.tabs}>
          {CHOICES.map((each) => (
            <label key={each.id}>
              <input type="radio" name="choice" checked={each.id === id} onChange={() => setId(each.id)} />
              <span>{each.name}</span>
            </label>
          ))}
        </div>
      </div>

      <ul className={css.examples} key={id}>
        {choice.ideas.map((name, i) => (
          <li key={name}>
            <div role="group" aria-label={`${name}, ${i === 0 ? "kept" : "passed over"}`} className={cn(css.example, i === 0 && css.kept)}>
              {example(id, i)}
            </div>
            <p className="mt-3 flex justify-between gap-3 px-1 text-[14px] leading-5">
              <span className="font-medium text-shell-text">{name}</span>
              <span className={i === 0 ? "text-accent-text" : "text-shell-secondary"}>{i === 0 ? "Kept" : "Passed over"}</span>
            </p>
          </li>
        ))}
      </ul>
      <dl aria-live="polite" className="mt-8 grid gap-5 px-2 text-[15px] leading-[1.5] md:grid-cols-3 md:gap-5 lg:px-1">
        {([["You asked", choice.asked], ["Why", choice.why]] as const).map(([term, words]) => (
          <div key={term}>
            <dt className="text-[13px] text-shell-secondary">{term}</dt>
            <dd className="mt-1 text-pretty">{words}</dd>
          </div>
        ))}
        <div>
          <dt className="text-[13px] text-shell-secondary">About this example</dt>
          <dd className="mt-1 text-[13px] leading-5 text-shell-secondary text-pretty">
            The choices are made up. The weather is real, from <a href="https://open-meteo.com/" className="shell-focus -my-3 inline-flex min-h-11 items-center rounded-sm underline underline-offset-2">Open-Meteo</a>.
          </dd>
        </div>
      </dl>
    </figure>
  );
}
