"use client";

import { useState, type CSSProperties } from "react";
import css from "./ui-examples.module.css";

export type ExampleId = "tempo" | "levels" | "key" | "export";

const TRACKS = ["Drums", "Bass", "Voice", "Keys"];
const NOTES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
const WHITE = [0, 2, 4, 5, 7, 9, 11];
/** Each black key, and the white key it follows. */
const BLACK = [[1, 1], [3, 2], [6, 4], [8, 5], [10, 6]] as const;
const FORMATS = [["WAV", "Full quality", "4.1 MB"], ["MP3", "Small to send", "0.6 MB"], ["Stems", "One file per track", "16 MB"]] as const;
const WAVE = Array.from({ length: 44 }, (_, i) => Math.round(18 + 74 * Math.abs(Math.sin(i * 0.79) * Math.cos(i * 0.23 + 0.5))));

const vars = (values: Record<string, string | number>) => values as CSSProperties;

type Take<T> = { take: number; value: T; onChange: (value: T) => void };

function Levels({ take, value: levels, onChange: setLevels }: Take<number[]>) {
  return (
    <div className={[css.faders, css.bubbles, css.bars][take]}>
      {TRACKS.map((name, i) => (
        <label key={name} style={vars({ "--at": levels[i]! / 100 })}>
          <span className={css.control}>
            <i aria-hidden="true" />
            <input type="range" aria-label={name} value={levels[i]} onChange={(event) => setLevels(levels.map((old, j) => (j === i ? event.target.valueAsNumber : old)))} />
          </span>
          <span aria-hidden="true">{name}</span>
        </label>
      ))}
    </div>
  );
}

function Key({ take, value: note, onChange: setNote }: Take<number>) {
  const key = (i: number, className?: string, style?: CSSProperties) => (
    <button key={i} type="button" aria-label={NOTES[i]} aria-pressed={i === note} onClick={() => setNote(i)} className={className} style={style}>
      <span aria-hidden="true">{NOTES[i]}</span>
    </button>
  );
  if (take === 0) {
    return (
      <div className={css.piano}>
        {WHITE.map((i) => key(i, css.white))}
        {BLACK.map(([i, after]) => key(i, css.black, { left: `${(after / 7) * 100}%` }))}
      </div>
    );
  }
  if (take === 1) {
    return (
      <div className={css.circle}>
        <strong aria-hidden="true">{NOTES[note]}<small>minor</small></strong>
        {NOTES.map((_, at) => {
          const angle = (at / 12) * Math.PI * 2 - Math.PI / 2;
          return key((at * 7) % 12, undefined, { left: `${(50 + 41 * Math.cos(angle)).toFixed(2)}%`, top: `${(50 + 41 * Math.sin(angle)).toFixed(2)}%` });
        })}
      </div>
    );
  }
  return <div className={css.grid}>{NOTES.map((_, i) => key(i))}</div>;
}

function Export({ take, value: format, onChange: setFormat }: Take<number>) {
  const pick = (i: number) => ({ type: "button" as const, "aria-pressed": i === format, onClick: () => setFormat(i) });
  if (take === 0) {
    return (
      <div className={css.record}>
        <div className={css.wave} aria-hidden="true">{WAVE.map((tall, i) => <i key={i} style={{ height: `${tall}%` }} />)}</div>
        <p><strong>Night bus</strong><span>{FORMATS[format]![2]}</span></p>
        <div className={css.segments}>{FORMATS.map(([name], i) => <button key={name} {...pick(i)}>{name}</button>)}</div>
      </div>
    );
  }
  return (
    <div className={take === 1 ? css.list : css.tiles}>
      {FORMATS.map(([name, about, size], i) => (
        <button key={name} {...pick(i)}>
          <strong>{name}</strong>
          <span>{take === 1 ? about : size}</span>
        </button>
      ))}
    </div>
  );
}

/** Three takes on each part of the sample app. The takes share one state, so changing one changes the others. The tempo pictures work at the top of the page. */
export function useUiExamples() {
  const [levels, setLevels] = useState([82, 64, 38, 52]);
  const [note, setNote] = useState(9);
  const [format, setFormat] = useState(0);
  function example(id: ExampleId, take: number) {
    if (id === "tempo") {
      // eslint-disable-next-line @next/next/no-img-element -- already sized and compressed
      return <img src={`/landing/card-${"abc"[take]}.webp`} alt="" width={640} height={392} loading="lazy" className={css.picture} />;
    }
    return (
      <div className={css.ui}>
        {id === "levels" && <Levels take={take} value={levels} onChange={setLevels} />}
        {id === "key" && <Key take={take} value={note} onChange={setNote} />}
        {id === "export" && <Export take={take} value={format} onChange={setFormat} />}
      </div>
    );
  }
  return example;
}
