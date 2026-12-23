"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";
import css from "./sample-app.module.css";

export type Look = "now" | "a" | "b" | "c";

const LANES = [["Kick", "x..x..x."], ["Snare", "..x...x."], ["Hat", "x.xxx.xx"], ["Clap", "....x..x"]] as const;
const STEPS = LANES[0][1].length;
const SETTINGS = [["Swing", "58"], ["Filter", "3400"], ["Echo", "42"]] as const;
const TRACKS = [["Drums", "Playing"], ["Bass", "Playing"], ["Voice", "Muted"]] as const;
const SLOWEST = 60;
const FASTEST = 140;

const KNOBS = [
  { name: "Filter", at: 56, ink: "#e2590c", tint: "#ffd0b0", say: (at: number) => `${(at * 0.061).toFixed(1)} kHz` },
  { name: "Echo", at: 42, ink: "#0b74b8", tint: "#b4e0ff", say: (at: number) => `${at}%` },
  { name: "Swing", at: 58, ink: "#08806c", tint: "#a9ecdc", say: (at: number) => `${at}%` },
  { name: "Drive", at: 30, ink: "#7a4bd0", tint: "#dccbff", say: (at: number) => `+${Math.round(at / 5)} dB` },
] as const;

const MARKS = Array.from({ length: 49 }, (_, i) => -132 + i * 5.5);

const clampTempo = (bpm: number) => Math.min(FASTEST, Math.max(SLOWEST, bpm));

/** A point on a knob, where 0 is its lowest setting and 100 its highest. */
const point = (at: number, radius: number) => {
  const angle = ((at * 2.7 - 225) * Math.PI) / 180;
  return `${(Math.cos(angle) * radius).toFixed(2)} ${(Math.sin(angle) * radius).toFixed(2)}`;
};
const arc = (at: number) => `M${point(0, 50)} A50 50 0 ${at * 2.7 > 180 ? 1 : 0} 1 ${point(at, 50)}`;

function PlayIcon({ playing }: { playing: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={playing ? "M4 3h3v10H4zM9 3h3v10H9z" : "M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z"} fill="currentColor" />
    </svg>
  );
}

/** The pads take one Tab stop, and the arrow keys move between them. */
function moveBetweenPads(event: KeyboardEvent<HTMLDivElement>) {
  const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -STEPS, ArrowDown: STEPS }[event.key];
  if (!by) return;
  event.preventDefault();
  const pads = [...event.currentTarget.querySelectorAll("button")];
  pads[pads.indexOf(event.target as HTMLButtonElement) + by]?.focus();
}

type SampleAppProps = {
  look: Look;
  /** What the builder set by hand on the pads. */
  corners?: number;
  gap?: number;
  /** Built with two mistakes in it, to compare with what was approved. */
  mistakes?: boolean;
  /** Draws a box around where the mistakes are. */
  marked?: boolean;
};

/** Half Time, the small beat maker on the landing page. It is an ordinary app: every control on it works, without sound. */
export function SampleApp({ look, corners = 9, gap = 7, mistakes, marked }: SampleAppProps) {
  const [bpm, setBpm] = useState(92);
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(4);
  const [lit, setLit] = useState(() => LANES.map(([, steps]) => [...steps].map((each) => each === "x")));
  const [focus, setFocus] = useState(0);
  const [knobs, setKnobs] = useState<number[]>(() => KNOBS.map(({ at }) => at));

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setStep((now) => (now + 1) % STEPS), 30_000 / bpm);
    return () => clearInterval(timer);
  }, [playing, bpm]);

  const turn = -132 + ((bpm - SLOWEST) / (FASTEST - SLOWEST)) * 264;
  const toggle = (lane: number, at: number) => setLit((all) => all.map((row, i) => (i === lane ? row.map((on, j) => (j === at ? !on : on)) : row)));

  return (
    <div className={cn(css.app, mistakes && css.mistakes, marked && css.marked)}>
      <p className={css.where}>
        <strong>Night bus</strong>
        <span>A minor, 4 bars</span>
      </p>
      <div className={css.main}>
        <div key={look} data-sample-card="" className={cn(css.beat, css[look])}>
          {look === "now" && (
            <>
              <p className={css.formTitle}>Beat settings</p>
              <label>
                Tempo
                <input type="number" value={bpm} min={SLOWEST} max={FASTEST} onChange={(event) => setBpm(clampTempo(event.target.valueAsNumber || SLOWEST))} />
              </label>
              {SETTINGS.map(([name, value]) => (
                <label key={name}>
                  {name}
                  <input inputMode="numeric" defaultValue={value} />
                </label>
              ))}
            </>
          )}

          {look === "a" && (
            <>
              <div className={css.padsTop}>
                <p className={css.bpm}>
                  <strong>{bpm}</strong> BPM
                </p>
                <button type="button" className={css.key} aria-label="Slower" onClick={() => setBpm(clampTempo(bpm - 2))}>−</button>
                <button type="button" className={css.key} aria-label="Faster" onClick={() => setBpm(clampTempo(bpm + 2))}>+</button>
                <button type="button" className={cn(css.key, css.play)} aria-label={playing ? "Pause" : "Play"} onClick={() => setPlaying(!playing)}>
                  <PlayIcon playing={playing} />
                </button>
              </div>
              <div role="group" aria-label="Pads" className={css.lanes} style={{ gap }} onKeyDown={moveBetweenPads}>
                {LANES.map(([name], lane) => (
                  <div key={name} className={css.lane} style={{ gap }}>
                    <span>{name}</span>
                    {lit[lane]!.map((on, at) => {
                      const nth = lane * STEPS + at;
                      return (
                        <button
                          key={at}
                          type="button"
                          aria-label={`${name} ${at + 1}`}
                          aria-pressed={on}
                          tabIndex={nth === focus ? 0 : -1}
                          onFocus={() => setFocus(nth)}
                          onClick={() => toggle(lane, at)}
                          className={cn(css.pad, at === step && css.at)}
                          style={{ borderRadius: corners }}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </>
          )}

          {look === "b" && (
            <>
              <div className={css.read}>
                <p>
                  <i className={playing ? css.on : undefined} />
                  {playing ? "Playing" : "Paused"}
                </p>
                <strong>{bpm}</strong>
                <span>BPM</span>
              </div>
              <div className={css.wheel}>
                <svg viewBox="-150 -150 300 300" aria-hidden="true">
                  {MARKS.map((mark) => (
                    <line key={mark} y1="-143" y2={mark % 33 ? -135 : -131} transform={`rotate(${mark})`} className={mark <= turn ? css.on : undefined} />
                  ))}
                </svg>
                <div className={css.disc}>
                  <b style={{ rotate: `${turn}deg` }} />
                  <input type="range" aria-label="Tempo" min={SLOWEST} max={FASTEST} value={bpm} onChange={(event) => setBpm(event.target.valueAsNumber)} />
                  <button type="button" className={css.press} aria-label={playing ? "Pause" : "Play"} onClick={() => setPlaying(!playing)}>
                    <PlayIcon playing={playing} />
                  </button>
                </div>
              </div>
            </>
          )}

          {look === "c" && (
            <>
              <p className={css.rackTop}>
                {bpm} <span>BPM</span>
              </p>
              <div className={css.rack}>
                {KNOBS.map(({ name, ink, tint, say }, i) => {
                  const at = knobs[i]!;
                  return (
                    <div key={name} className={css.cell}>
                      <span style={{ background: tint }}>{name}</span>
                      <div className={css.knob}>
                        <svg viewBox="-58 -58 116 116" aria-hidden="true">
                          <path d={arc(100)} className={css.rest} />
                          <path d={arc(at)} style={{ stroke: ink }} />
                          <circle r="38" className={css.cap} />
                          <path d={`M${point(at, 17)} L${point(at, 34)}`} className={css.hand} />
                        </svg>
                        <input type="range" aria-label={name} aria-valuetext={say(at)} value={at} onChange={(event) => setKnobs(knobs.map((old, j) => (j === i ? event.target.valueAsNumber : old)))} />
                      </div>
                      <b>{say(at)}</b>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className={css.side}>
          {TRACKS.map(([name, state]) => (
            <p key={name} className={css.track}>
              <strong>{name}</strong>
              <span>{state}</span>
            </p>
          ))}
          <p className={css.export}>Export loop</p>
        </div>
      </div>
    </div>
  );
}
