"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { SampleApp, type Look } from "./sample-app";
import css from "./idea-demo.module.css";

const LOOKS = {
  now: { name: "Now", title: "", summary: "This is how it is today." },
  a: { name: "A · Pads", title: "Pads", summary: null },
  b: { name: "B · One wheel", title: "One wheel", summary: "Turn for tempo, press for play." },
  c: { name: "C · A rack", title: "A rack", summary: "Every sound gets its own knob." },
} as const satisfies Record<Look, { name: string; title: string; summary: string | null }>;
type Idea = Exclude<Look, "now">;
const IDS = Object.keys(LOOKS) as Look[];
const IDEAS = IDS.filter((id): id is Idea => id !== "now");

const SLIDES = [
  { id: "corners", name: "Corners", min: 2, max: 24, start: 9 },
  { id: "gap", name: "Gap", min: 3, max: 12, start: 7 },
] as const;
type Shape = Record<(typeof SLIDES)[number]["id"], number>;
const START: Shape = { corners: 9, gap: 7 };

/** Trying ideas, then one is kept and can still be undone, then the agent has been told. */
type Step = { at: "trying" } | { at: "kept"; idea: Idea } | { at: "told"; idea: Idea; why: string };

function Slide({ slide, value, onChange }: { slide: (typeof SLIDES)[number]; value: number; onChange: (value: number) => void }) {
  const { name, min, max } = slide;
  return (
    <label className={css.slide} style={{ "--at": `${((value - min) / (max - min)) * 100}%` } as CSSProperties}>
      <span>{name}</span>
      <span>{value} px</span>
      <input type="range" aria-label={name} aria-valuetext={`${value} px`} min={min} max={max} value={value} onChange={(event) => onChange(event.target.valueAsNumber)} />
    </label>
  );
}

function Heard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={css.heard}>
      <p className={css.label}>{label}</p>
      {children}
    </div>
  );
}

/** A working copy of Studio's panel over a sample app, and what the coding agent hears from it. */
export function IdeaDemo() {
  const [look, setLook] = useState<Look>("a");
  const [shape, setShape] = useState(START);
  const [step, setStep] = useState<Step>({ at: "trying" });
  const [why, setWhy] = useState("");
  const next = useRef<HTMLElement>(null);
  const moved = useRef(false);

  // The button that was pressed is gone, so the keyboard goes on from what replaced it.
  useEffect(() => {
    if (moved.current) next.current?.focus({ preventScroll: true });
  }, [step.at]);

  const go = (to: Step) => {
    moved.current = true;
    setStep(to);
  };
  const changed = SLIDES.filter(({ id }) => shape[id] !== START[id]).map(({ id, name }) => `${name} ${shape[id]}px`);
  const choices = look === "a" ? changed : [];
  const again = () => {
    setLook("a");
    setShape(START);
    setWhy("");
    go({ at: "trying" });
  };

  return (
    <div role="group" aria-label="Try a sample: three ideas in a running app" className={css.stage}>
      <div className={css.window}>
        <div className={css.bar} aria-hidden="true">
          <i />
          <i />
          <i />
          <span>localhost:5173</span>
        </div>
        <SampleApp look={look} corners={shape.corners} gap={shape.gap} />

        <div className={css.dock}>
          {step.at === "trying" && (
            <div className={cn(css.panel, css.strip)}>
              <div role="radiogroup" aria-label="Ideas" className={css.cards}>
                {IDS.map((id) => (
                  <label key={id} className={css.card}>
                    <input
                      ref={id === look ? (node) => { next.current = node; } : undefined}
                      type="radio"
                      name="idea"
                      checked={look === id}
                      onChange={() => setLook(id)}
                    />
                    {/* eslint-disable-next-line @next/next/no-img-element -- already sized and compressed */}
                    <img src={`/landing/card-${id}.webp`} alt="" width={640} height={330} />
                    <span>
                      {LOOKS[id].name}
                      {id === "a" && changed.length > 0 && " · shaped"}
                    </span>
                  </label>
                ))}
              </div>
              <div className={css.foot}>
                {look === "a"
                  ? SLIDES.map((slide) => <Slide key={slide.id} slide={slide} value={shape[slide.id]} onChange={(value) => setShape({ ...shape, [slide.id]: value })} />)
                  : <p>{LOOKS[look].summary}</p>}
                <button type="button" className={css.ink} disabled={look === "now"} onClick={() => look !== "now" && go({ at: "kept", idea: look })}>
                  {look === "now" ? "Pick an idea" : `Keep ${look.toUpperCase()}`}
                </button>
              </div>
            </div>
          )}

          {step.at === "kept" && (
            <form
              className={cn(css.panel, css.kept)}
              onSubmit={(event) => {
                event.preventDefault();
                go({ at: "told", idea: step.idea, why: why.trim() });
              }}
            >
              <p>
                <strong>Kept {LOOKS[step.idea].name}.</strong> {choices.length > 0 && `${choices.join(", ")}. `}It’s in app.css and beat-card.jsx.
              </p>
              <input
                ref={(node) => { next.current = node; }}
                value={why}
                maxLength={120}
                onChange={(event) => setWhy(event.target.value)}
                placeholder="Why this one? (optional)"
                aria-label="Why this one? (optional)"
              />
              <button type="button" onClick={() => go({ at: "trying" })}>Undo</button>
              <button type="submit" className={css.ink}>Done</button>
            </form>
          )}

          {step.at === "told" && (
            <div className={cn(css.panel, css.kept)}>
              <p>
                <strong>{LOOKS[step.idea].title} is in your code.</strong> Your agent knows.
              </p>
              <button ref={(node) => { next.current = node; }} type="button" onClick={again}>Try the sample again</button>
            </div>
          )}
        </div>
      </div>

      <section aria-labelledby="agent-hears" className={css.agent}>
        <h2 id="agent-hears">What your agent hears</h2>
        <Heard label="You asked">
          <p>
            The builder pointed at “Beat settings” and asked:
            <q>I want to play it, not fill in a form</q>
          </p>
          <p>It is BeatCard, in src/beat-card.jsx.</p>
          <p>Make three ideas that take different approaches.</p>
        </Heard>
        <div aria-live="polite">
          {step.at === "told" ? (
            <Heard label="You kept one">
              <p>
                The builder kept <mark>{LOOKS[step.idea].name}</mark>
                {choices.length > 0 && <>, with <mark>{choices.join(" and ")}</mark></>}. It is in the app now: src/app.css, src/beat-card.jsx.
              </p>
              <p>Not chosen: {IDEAS.filter((id) => id !== step.idea).map((id) => LOOKS[id].title).join(", ")}.</p>
              {step.why && <p className={css.why}>Why: {step.why}</p>}
            </Heard>
          ) : (
            <p className={css.waiting}>{step.at === "kept" ? "Waiting until you’re done." : "Waiting for you to choose."}</p>
          )}
        </div>
      </section>
    </div>
  );
}
