/**
 * Every hour of weather over Varna from 2015 to 2025, from the Data Art repo's Varna Weather Galaxy
 * (Open-Meteo, CC BY 4.0). Two hours share one sample here, so the file stays small. The spiral, the coils
 * and the colors follow that piece's `spiral.js` and `lenses.js`.
 */
export const FIRST_YEAR = 2015;
export const YEARS = 11;
export const PER_DAY = 12;
export const COLDEST = -14;
export const HOTTEST = 36;
export const RAMP = ["#d8efff", "#2a63f5", "#4fb0a2", "#ffb347", "#ff2612"] as const;
const DAY = 86_400_000;

export type Weather = {
  count: number;
  days: number;
  temperature: Float32Array;
  /** The mean of the day around each sample. */
  average: Float32Array;
  pressure: Float32Array;
  rain: Float32Array;
};

let loading: Promise<Weather> | undefined;

export function loadWeather(): Promise<Weather> {
  loading ??= fetch("/landing/varna-weather.bin")
    .then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(new Error("The weather did not load"))))
    .then((buffer) => {
      const bytes = new Uint8Array(buffer);
      const count = bytes.length / 3;
      const temperature = Float32Array.from(bytes.subarray(0, count), (each) => each / 4 - 20);
      return {
        count,
        days: count / PER_DAY,
        temperature,
        average: smooth(temperature, PER_DAY),
        pressure: smooth(Float32Array.from(bytes.subarray(count, count * 2), (each) => each / 3 + 970), 6),
        rain: Float32Array.from(bytes.subarray(count * 2), (each) => each / 10),
      };
    });
  loading.catch(() => { loading = undefined; });
  return loading;
}

function smooth(values: Float32Array, width: number) {
  const sums = new Float64Array(values.length + 1);
  values.forEach((value, i) => { sums[i + 1] = sums[i]! + value; });
  return values.map((_, i) => {
    const from = Math.max(0, i - width / 2);
    const to = Math.min(values.length, i + width / 2);
    return (sums[to]! - sums[from]!) / (to - from);
  });
}

export const dateOf = (day: number) => new Date(Date.UTC(FIRST_YEAR, 0, 1) + day * DAY);
export const dayOf = (year: number, month: number, date: number) => (Date.UTC(year, month, date) - Date.UTC(FIRST_YEAR, 0, 1)) / DAY;

/** Years since 2015 began, so every year is one full turn whatever its length. */
export function yearsAt(sample: number) {
  const year = dateOf(Math.floor(sample / PER_DAY)).getUTCFullYear();
  return year - FIRST_YEAR + (sample / PER_DAY - dayOf(year, 0, 1)) / (dayOf(year + 1, 0, 1) - dayOf(year, 0, 1));
}

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

export function colorOf(temperature: number) {
  const at = Math.min(3.999, Math.max(0, ((temperature - COLDEST) / (HOTTEST - COLDEST)) * 4));
  const [low, high] = [rgb(RAMP[Math.floor(at)]!), rgb(RAMP[Math.floor(at) + 1]!)];
  return `rgb(${low.map((each, i) => Math.round(each + (high[i]! - each) * (at % 1))).join(" ")})`;
}
