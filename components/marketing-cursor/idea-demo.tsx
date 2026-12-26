"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, CircleMinus, Component, FileCode2, FilePen, Layers2, MessageCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { SampleApp, type Look } from "./sample-app";
import css from "./idea-demo.module.css";

const LOOKS = {
  now: { name: "Now", title: "", summary: "This is how it is today." },
  a: { name: "A · Galaxy", title: "Galaxy", summary: null },
  b: { name: "B · Climb", title: "Climb", summary: "The years stack up, and warmth pushes them out." },
  c: { name: "C · Calendar", title: "Calendar", summary: "A row for each year, a column for each day." },
} as const satisfies Record<Look, { name: string; title: string; summary: string | null }>;
type Idea = Exclude<Look, "now">;
const IDS = Object.keys(LOOKS) as Look[];
const IDEAS = IDS.filter((id): id is Idea => id !== "now");

const SLIDES = [
  { id: "coil", name: "Coil", unit: "%", min: 0, max: 40, start: 17 },
  { id: "grain", name: "Grain", unit: "px", min: 1, max: 5, start: 2 },
] as const;
type Shape = Record<(typeof SLIDES)[number]["id"], number>;
const START: Shape = { coil: 17, grain: 2 };

/** Trying ideas, then one is kept and can still be undone, then the agent has been told. */
type Step = { at: "trying" } | { at: "kept"; idea: Idea } | { at: "told"; idea: Idea; why: string };

function Slide({ slide, value, onChange }: { slide: (typeof SLIDES)[number]; value: number; onChange: (value: number) => void }) {
  const { name, unit, min, max } = slide;
  return (
    <label className={css.slide} style={{ "--at": `${((value - min) / (max - min)) * 100}%` } as CSSProperties}>
      <span>{name}</span>
      <span>{value} {unit}</span>
      <input type="range" aria-label={name} aria-valuetext={`${value} ${unit}`} min={min} max={max} value={value} onChange={(event) => onChange(event.target.valueAsNumber)} />
    </label>
  );
}

const STEPS = [
  ["Point", "Click a part of your running app and say what you want, in your own words."],
  ["Shape", "Switch between ideas in place. Drag a value until it looks right."],
  ["Keep", "The one you keep is in your code, with your numbers written in."],
] as const;

/** One thing the agent has been told, or will be. */
function Fact({ icon: Icon, name, children }: { icon: LucideIcon; name: string; children?: string | false }) {
  return (
    <div className={cn(css.fact, !children && css.later)}>
      <dt>
        <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
        {name}
      </dt>
      <dd>{children || <span className="sr-only">Not yet</span>}</dd>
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
  const changed = SLIDES.filter(({ id }) => shape[id] !== START[id]).map(({ id, name, unit }) => `${name} ${shape[id]}${unit}`);
  const choices = look === "a" ? changed : [];
  const again = () => {
    setLook("a");
    setShape(START);
    setWhy("");
    go({ at: "trying" });
  };

  const told = step.at === "told" && step;
  const [status, detail] = told
    ? ["Passed to your agent", told.why ? "What you kept, passed over, and why." : "What you kept and passed over."]
    : step.at === "kept"
      ? ["Waiting until you’re done", "You can still undo it."]
      : ["Waiting for you to choose", "Try the ideas in the app, then keep one."];
  const reached = step.at === "trying" ? 1 : 2;

  return (
    <>
      <div role="group" aria-label="Try a sample: three ideas in a running app" className={css.stage}>
        <div className={css.inset}>
          <div className={css.window}>
            <div className={css.bar} aria-hidden="true">
              <i />
              <i />
              <i />
              <span>localhost:5173</span>
            </div>
            <div className={css.screen}><SampleApp look={look} coil={shape.coil} grain={shape.grain} /></div>

            <div data-dock="" className={css.dock}>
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
                        <img src={`/landing/card-${id}.webp`} alt="" width={640} height={360} />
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
                    <strong>Kept {LOOKS[step.idea].name}.</strong> {choices.length > 0 && `${choices.join(", ")}. `}It’s in app.css and weather-field.jsx.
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
        </div>

        <section aria-labelledby="agent-hears" className={css.agent}>
          <h2 id="agent-hears">What your agent hears</h2>
          <p className={css.sub}>It builds the ideas. You decide.</p>
          <p className={css.label}>You asked</p>
          <p className={css.field}>I want to feel the years turn, not read a chart</p>
          <dl>
            <Fact icon={Component} name="Part">WeatherField</Fact>
            <Fact icon={FileCode2} name="File">src/weather-field.jsx</Fact>
            <Fact icon={Layers2} name="Ideas">Three, each different</Fact>
            <Fact icon={Check} name="Kept">{told && [LOOKS[told.idea].name, ...choices].join(", ")}</Fact>
            <Fact icon={FilePen} name="In the app">{told && "app.css, weather-field.jsx"}</Fact>
            <Fact icon={CircleMinus} name="Not chosen">{told && IDEAS.filter((id) => id !== told.idea).map((id) => LOOKS[id].title).join(", ")}</Fact>
            <Fact icon={MessageCircle} name="Why">{told && (told.why || "You didn’t say")}</Fact>
          </dl>
        </section>
      </div>

      <div role="status" className={css.toast}>
        {told ? <Check size={16} strokeWidth={2} aria-hidden="true" /> : <i aria-hidden="true" />}
        <p>
          <strong>{status}</strong>
          <span>{detail}</span>
        </p>
      </div>

      <ol className={css.steps}>
        {STEPS.map(([title, body], at) => (
          <li key={title} aria-current={at === reached ? "step" : undefined} data-reached={at <= reached}>
            <h2>{title}</h2>
            <p>{body}</p>
          </li>
        ))}
      </ol>
    </>
  );
}
