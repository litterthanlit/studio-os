"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { COLDEST, colorOf, dateOf, dayOf, FIRST_YEAR, HOTTEST, loadWeather, PER_DAY, RAMP, YEARS, type Weather } from "./weather";
import css from "./ui-examples.module.css";

export type ExampleId = "shape" | "day" | "year" | "warmth";
type Take<T> = { take: number; weather: Weather; value: T; onChange: (value: T) => void };

const DATE = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const MONTHS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
/** A clear spring day, cold at dawn and warm by the afternoon. */
const SPRING_DAY = dayOf(2025, 3, 25);
const degrees = (value: number) => `${value.toFixed(0).replace("-", "−").replace(/^−0$/, "0")}°`;
const n = (value: number) => value.toFixed(1);
/** A point on a circle, where 0 is the top and 1 is all the way round. */
const around = (turn: number, radius: number) => `${n(Math.sin(turn * Math.PI * 2) * radius)} ${n(-Math.cos(turn * Math.PI * 2) * radius)}`;
const arc = (from: number, to: number, radius: number) => `M${around(from, radius)}A${radius} ${radius} 0 0 1 ${around(to, radius)}`;

function Day({ take, weather, value: day, onChange }: Take<number>) {
  const hours = [...weather.temperature.subarray(day * PER_DAY, (day + 1) * PER_DAY)];
  const [low, high] = [Math.min(...hours), Math.max(...hours)];
  const height = (each: number) => 112 - ((each - low) / Math.max(4, high - low)) * 84;
  const picture = [
    <svg key="clock" viewBox="-110 -110 220 220" aria-hidden="true" className={css.clock}>
      {/* Noon is at the top and midnight at the bottom. */}
      {hours.map((each, i) => {
        const from = i / PER_DAY + 0.5;
        return <path key={i} d={arc(from + 0.008, from + 1 / PER_DAY - 0.008, 58 + ((each - low) / Math.max(4, high - low)) * 28)} stroke={colorOf(each)} strokeWidth="16" fill="none" />;
      })}
      <text y="4" className={css.big}>{degrees(high)}</text>
      <text y="24" className={css.small}>low {degrees(low)}</text>
    </svg>,
    <svg key="curve" viewBox="0 0 260 150" aria-hidden="true" className={css.curve}>
      <defs>
        <linearGradient id="day-heat">{hours.map((each, i) => <stop key={i} offset={i / (PER_DAY - 1)} stopColor={colorOf(each)} />)}</linearGradient>
      </defs>
      <polyline points={hours.map((each, i) => `${n(8 + (i / (PER_DAY - 1)) * 244)},${n(height(each))}`).join(" ")} stroke="url(#day-heat)" />
      {["0", "6", "12", "18"].map((hour, i) => <text key={hour} x={8 + i * 66} y="142" className={css.small}>{hour}:00</text>)}
    </svg>,
    <table key="table" className={css.table}>
      <tbody>
        {[0, 2, 4, 6, 8, 10].map((i) => (
          <tr key={i}>
            <th scope="row">{String(i * 2).padStart(2, "0")}:00</th>
            <td>{degrees(hours[i]!)}</td>
            <td>{degrees(hours[i + 1]!)}</td>
          </tr>
        ))}
      </tbody>
    </table>,
  ][take];
  const go = (by: number) => onChange((day + by + weather.days) % weather.days);
  return (
    <>
      {picture}
      <div className={css.step}>
        <button type="button" aria-label="The day before" onClick={() => go(-1)}>←</button>
        <span>{DATE.format(dateOf(day))}</span>
        <button type="button" aria-label="The day after" onClick={() => go(1)}>→</button>
      </div>
    </>
  );
}

function Year({ take, weather, value: year, onChange }: Take<number>) {
  const months = useMemo(() => Array.from({ length: YEARS }, (_, y) => Array.from({ length: 12 }, (_, m) => {
    const part = weather.temperature.subarray(dayOf(FIRST_YEAR + y, m, 1) * PER_DAY, dayOf(FIRST_YEAR + y, m + 1, 1) * PER_DAY);
    return part.reduce((sum, each) => sum + each, 0) / part.length;
  })), [weather]);
  const mean = months[year]!.reduce((sum, each) => sum + each, 0) / 12;
  const range = <input type="range" aria-label="Year" aria-valuetext={String(FIRST_YEAR + year)} min={0} max={YEARS - 1} value={year} onChange={(event) => onChange(event.target.valueAsNumber)} />;
  if (take === 2) {
    return (
      <div className={css.grid}>
        {months.map((_, y) => (
          <button key={y} type="button" aria-pressed={y === year} onClick={() => onChange(y)}>{FIRST_YEAR + y}</button>
        ))}
      </div>
    );
  }
  if (take === 1) {
    return (
      <div className={css.dial}>
        <strong>{FIRST_YEAR + year}</strong>
        <span>{mean.toFixed(1)} °C on average</span>
        {range}
        <div aria-hidden="true" className={css.months}>{months[year]!.map((each, m) => <i key={m} style={{ background: colorOf(each) }}>{MONTHS[m]}</i>)}</div>
      </div>
    );
  }
  return (
    <div className={css.rings}>
      <svg viewBox="-120 -120 240 240" aria-hidden="true">
        {months.map((row, y) => (
          <g key={y} opacity={y === year ? 1 : 0.34}>
            {row.map((each, m) => <path key={m} d={arc(m / 12 + 0.75, (m + 1) / 12 + 0.75, 38 + y * 7.4)} stroke={colorOf(each)} strokeWidth={y === year ? 7 : 3.5} fill="none" />)}
          </g>
        ))}
        <text y="6" className={css.medium}>{FIRST_YEAR + year}</text>
      </svg>
      {range}
    </div>
  );
}

function Warmth({ take, weather, value: warm, onChange }: Take<number>) {
  const hours = useMemo(() => {
    const bins = new Array<number>(HOTTEST - COLDEST + 1).fill(0);
    for (const each of weather.temperature) bins[Math.min(bins.length - 1, Math.max(0, Math.round(each) - COLDEST))]! += 2;
    return bins;
  }, [weather]);
  const most = Math.max(...hours);
  const range = <input type="range" aria-label="Temperature" aria-valuetext={`${warm} degrees`} min={COLDEST} max={HOTTEST} value={warm} onChange={(event) => onChange(event.target.valueAsNumber)} />;
  const place = `${((warm - COLDEST) / (HOTTEST - COLDEST)) * 100}%`;
  if (take === 0) {
    return (
      <div className={css.hours}>
        <strong>{degrees(warm)}</strong>
        <span>{hours[warm - COLDEST]!.toLocaleString("en")} hours</span>
        <div className={css.bars}>
          {hours.map((each, i) => <i key={i} aria-hidden="true" style={{ height: `${Math.max(1.5, (each / most) * 100)}%`, background: colorOf(i + COLDEST), opacity: i + COLDEST === warm ? 1 : 0.5 }} />)}
          {range}
        </div>
      </div>
    );
  }
  if (take === 1) {
    return (
      <div className={css.ramp}>
        <div style={{ background: `linear-gradient(90deg, ${RAMP.join(", ")})` }}>
          <i aria-hidden="true" style={{ left: place }}>{degrees(warm)}</i>
          {range}
        </div>
        <p><span>{degrees(COLDEST)}</span><span>{degrees(HOTTEST)}</span></p>
      </div>
    );
  }
  return (
    <div className={css.swatches}>
      {[-8, 2, 12, 22, 32].map((each, i, all) => {
        const nearest = all.reduce((best, other) => (Math.abs(other - warm) < Math.abs(best - warm) ? other : best));
        return (
          <button key={each} type="button" aria-pressed={each === nearest} onClick={() => onChange(each)}>
            <i aria-hidden="true" style={{ background: colorOf(each) }} />
            {["Freezing", "Cold", "Mild", "Warm", "Hot"][i]}
          </button>
        );
      })}
    </div>
  );
}

/** Three takes on four parts of the sample app, on its real record. The takes share one state, so changing one changes the others. */
export function useUiExamples() {
  const [weather, setWeather] = useState<Weather>();
  const [day, setDay] = useState(SPRING_DAY);
  const [year, setYear] = useState(9);
  const [warm, setWarm] = useState(24);
  useEffect(() => {
    loadWeather().then(setWeather, () => { /* The examples stay empty. */ });
  }, []);

  function example(id: ExampleId, take: number): ReactNode {
    // eslint-disable-next-line @next/next/no-img-element -- already sized and compressed
    if (id === "shape") return <img src={`/landing/card-${"abc"[take]}.webp`} alt="" width={640} height={464} loading="lazy" className={css.picture} />;
    if (!weather) return null;
    return (
      <div className={css.ui}>
        {id === "day" && <Day take={take} weather={weather} value={day} onChange={setDay} />}
        {id === "year" && <Year take={take} weather={weather} value={year} onChange={setYear} />}
        {id === "warmth" && <Warmth take={take} weather={weather} value={warm} onChange={setWarm} />}
      </div>
    );
  }
  return example;
}
