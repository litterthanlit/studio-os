"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { FIRST_YEAR, loadWeather, YEARS } from "./weather";
import { weatherField, type ShapeName } from "./weather-field";
import css from "./sample-app.module.css";

export type Look = ShapeName;

type SampleAppProps = {
  look: Look;
  /** What the builder set by hand on the galaxy. */
  coil?: number;
  grain?: number;
  /** A picture in place of the drawing, for a sample nobody plays with. */
  still?: boolean;
  /** Built with two mistakes in it, to compare with what was approved. */
  mistakes?: boolean;
  /** Draws a box around where the mistakes are. */
  marked?: boolean;
};

/** Varna Weather Galaxy, a piece from the Data Art repo, as the app on the landing page. It draws its real record and every control works. */
export function SampleApp({ look, coil = 17, grain = 2, still, mistakes, marked }: SampleAppProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<ReturnType<typeof weatherField>>(null);
  const [drawing, setDrawing] = useState(false);
  const [year, setYear] = useState(0);
  const [turning, setTurning] = useState(false);
  const pressed = useRef(false);
  const wanted = useRef({ shape: look, coil, grain, year });

  useEffect(() => {
    wanted.current = { shape: look, coil, grain, year };
    field.current?.set(wanted.current);
  }, [look, coil, grain, year]);
  useEffect(() => field.current?.turn(turning), [turning, drawing]);

  useEffect(() => {
    if (still) return;
    let gone = false;
    loadWeather().then((weather) => {
      if (gone || !canvas.current) return;
      field.current = weatherField(canvas.current, weather, wanted.current, () => { if (!pressed.current) setTurning(false); });
      if (!field.current) return;
      setDrawing(true);
      setTurning(!matchMedia("(prefers-reduced-motion: reduce)").matches);
    }).catch(() => { /* The picture stays. */ });
    return () => {
      gone = true;
      field.current?.stop();
      field.current = null;
    };
  }, [still]);

  const held = useRef<number | null>(null);
  const turns = look === "a" || look === "b";

  return (
    <div className={cn(css.app, still && css.still, mistakes && css.mistakes, marked && css.marked)}>
      <div data-sample-card="" className={css.stage}>
        {/* eslint-disable-next-line @next/next/no-img-element -- already sized and compressed */}
        {!drawing && <img src={still ? "/landing/weather.webp" : `/landing/card-${look}.webp`} alt="" className={css.picture} />}
        {!still && (
          <canvas
            ref={canvas}
            role="img"
            aria-label="Eleven years of weather over Varna, one point of light for each stretch of time, from blue for cold to red for hot"
            data-turns={turns}
            className={css.canvas}
            onPointerDown={(event) => { held.current = event.clientX; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerMove={(event) => {
              if (held.current === null) return;
              field.current?.drag((event.clientX - held.current) * 0.006);
              held.current = event.clientX;
            }}
            onPointerUp={() => { held.current = null; }}
            onPointerCancel={() => { held.current = null; }}
          />
        )}
      </div>
      <div data-ui="" className={css.top}>
        <p className={css.title}>
          <strong>Varna Weather Galaxy</strong>
          <span>96,432 hours over the Black Sea</span>
        </p>
        <div className={css.controls}>
          <label className={css.year}>
            <span>{year ? FIRST_YEAR + year - 1 : "All years"}</span>
            <input type="range" aria-label="Year" aria-valuetext={year ? String(FIRST_YEAR + year - 1) : "All years"} min={0} max={YEARS} value={year} onChange={(event) => setYear(event.target.valueAsNumber)} />
          </label>
          <button type="button" className={css.turn} disabled={!still && (!turns || !drawing)} aria-label={turning ? "Stop turning" : "Turn"} onClick={() => { pressed.current = true; setTurning(!turning); }}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d={turning ? "M4 3h3v10H4zM9 3h3v10H9z" : "M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z"} fill="currentColor" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
