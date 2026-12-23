import { readFileSync } from "node:fs";
import path from "node:path";

/** The app in the landing page’s pictures: tide times for swimmers, and three ideas for one of its parts. */
const font = readFileSync(path.join(process.cwd(), "node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2")).toString("base64");
/** A picture drawn by scripts/landing-water.ts. */
const water = (name: string) => `url(data:image/webp;base64,${readFileSync(path.join(process.cwd(), `scripts/fixtures/landing-${name}.webp`)).toString("base64")})`;

export const css = `@font-face{font-family:Geist;src:url(data:font/woff2;base64,${font});font-weight:100 900}
*{box-sizing:border-box;margin:0}
body{font:400 15px/1.5 Geist,sans-serif;color:#17211f;background:#f3f4f1;-webkit-font-smoothing:antialiased}
.page{max-width:1160px;margin:0 auto;padding:28px 40px 60px}
.top{display:flex;align-items:center;gap:28px;height:44px;font-size:14px}
.top b{font-weight:600;font-size:17px;letter-spacing:-.02em;margin-right:auto}
.top a{color:#5a6663;text-decoration:none}.top a.on{color:#17211f;font-weight:500}
.where{display:flex;align-items:baseline;gap:14px;margin:34px 0 20px}
h1{font-size:34px;font-weight:500;letter-spacing:-.035em;line-height:1.1}
.where span{color:#5a6663}
.main{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(0,1fr);gap:20px}
.side{display:grid;gap:12px;align-content:start}
.swim{background:#fff;border-radius:14px;padding:16px 18px;display:grid;gap:2px}
.swim b{font-weight:500}.swim span{color:#5a6663;font-size:14px}
.go{height:46px;border:0;border-radius:12px;background:#17211f;color:#fff;font:500 15px Geist,sans-serif}
.days{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-top:20px}
.day{background:#fff;border-radius:14px;padding:16px 18px;color:#5a6663;font-size:14px}.day b{display:block;color:#17211f;font-weight:500;font-size:15px}
.tide{background:#fff;border-radius:18px;height:360px;overflow:hidden;position:relative}
@media(max-width:700px){.page{padding:14px 16px 40px}.where{margin:18px 0 14px;display:block}h1{font-size:28px}.main{grid-template-columns:minmax(0,1fr)}.top a{display:none}.tide{height:300px}.days{grid-template-columns:1fr 1fr}}
`;
const plainCss = `.tide{padding:24px 28px}.tide h2{font-size:16px;font-weight:500;margin-bottom:10px}.tide table{width:100%;border-collapse:collapse}.tide td{padding:17px 0;border-top:1px solid #e8ebe7}.tide td:last-child{text-align:right}
`;
const plain = `const tides = [["Low", "08:06", "0.9 m"], ["High", "14:20", "4.8 m"], ["Low", "20:31", "1.1 m"]];
export function TideCard() {
  return <section className="tide"><h2>Tides today</h2><table><tbody>
    {tides.map(([kind, time, height]) => <tr key={time}><td>{kind}</td><td>{time}</td><td>{height}</td></tr>)}
  </tbody></table></section>;
}
`;
export const APP = {
  "src/app.jsx": `import { createRoot } from "react-dom/client";
import { TideCard } from "./tide-card";
const swims = [["Mill Cove", "Good from 11:00"], ["Old Slipway", "Good from 12:30"], ["The Ledges", "High water only"]];
const days = [["Wed", "15:04"], ["Thu", "15:46"], ["Fri", "16:27"], ["Sat", "17:09"], ["Sun", "17:52"]];
function App() {
  return <div className="page">
    <header className="top"><b>Low Water</b><a className="on">Today</a><a>Places</a><a>Log</a></header>
    <div className="where"><h1>Mill Cove</h1><span>Tuesday, 11:40</span></div>
    <div className="main"><TideCard /><aside className="side">
      {swims.map(([name, when]) => <div className="swim" key={name}><b>{name}</b><span>{when}</span></div>)}
      <button className="go">Plan a swim</button></aside></div>
    <div className="days">{days.map(([day, time]) => <div className="day" key={day}><b>{day}</b>High {time}</div>)}</div>
  </div>;
}
createRoot(document.querySelector("#root")).render(<App />);
`,
  "src/tide-card.jsx": plain,
  "src/app.css": css + plainCss,
};
/** How high the water is, by the hour. */
const turns = [[1.8, 4.6], [8.1, 0.9], [14.33, 4.8], [20.52, 1.1], [26.8, 4.7]] as const;
const height = (hour: number) => {
  const next = Math.max(1, turns.findIndex(([at]) => at >= hour));
  const [[from, low], [to, high]] = [turns[next - 1]!, turns[next]!];
  return low + ((high - low) * (1 - Math.cos((Math.PI * (hour - from)) / (to - from)))) / 2;
};
const pts = Array.from({ length: 97 }, (_, i) => i / 4).map((t) => `${(t / 24 * 720).toFixed(1)},${(-height(t) * 40).toFixed(1)}`);
const nx = 11.667 / 24 * 720, ny = -height(11.667) * 40;
export const ideas = {
  a: {
    title: "Water line", summary: "The card fills to where the sea is now.",
    controls: [{ id: "level", name: "Water", unit: "%", min: 30, max: 76, step: 1, start: 52, more: "higher", less: "lower" }, { id: "swell", name: "Swell", unit: "", min: 0, max: 3, step: .1, start: 1, more: "rougher", less: "calmer" }],
    jsx: `const wave = "M0 0 C 90 -20 180 -20 270 0 S 450 20 540 0 S 720 -20 810 0 S 990 20 1080 0";
export function TideCard() {
  return <section className="tide">
    <div className="above" />
    <svg className="edge" aria-hidden="true"><clipPath id="wave"><path className="swell" d={wave + " V 900 H 0 Z"} /></clipPath></svg>
    <div className="under" />
    <svg className="edge" aria-hidden="true"><path className="swell line" d={wave} /></svg>
    <div className="level"><strong>3.3 m</strong><span>Rising</span></div>
    <p className="next">High 14:20<br />4.8 m</p><p className="low">Low 20:31, 1.1 m</p>
  </section>;
}
`,
    css: `.tide{--line:calc(100% - var(--tune-level, 52%));background:#b9d0d4}
.above{position:absolute;inset:auto 0 calc(var(--tune-level, 52%) - 64px);height:400px;background:${water("above")} 50% 100%/cover}
.under{position:absolute;inset:var(--line) 0 auto;height:440px;margin-top:-64px;padding-top:64px;background:linear-gradient(#0000 45%,#04262e99),${water("under")} 50% 0/cover;clip-path:url(#wave)}
.edge{position:absolute;left:0;top:var(--line);width:100%;height:1px;overflow:visible}.swell{transform:scaleY(var(--tune-swell, 1))}
#wave .swell{transform:translateY(64px) scaleY(var(--tune-swell, 1))}.line{fill:none;stroke:#f2fffa;stroke-width:2.5;opacity:.85;vector-effect:non-scaling-stroke}
.level{position:absolute;left:32px;bottom:26px;color:#fff;display:grid}.level strong{font-size:92px;line-height:1;font-weight:500;letter-spacing:-.055em}.level span{font-size:17px;order:-1;margin-bottom:4px}
.next{position:absolute;right:32px;top:26px;text-align:right;font-weight:500}.low{position:absolute;right:32px;bottom:32px;color:#fff}@media(max-width:700px){.low{display:none}.level{left:24px}.next{right:24px}}
`,
  },
  b: {
    title: "The day as a curve", summary: "The whole day at once, with now marked on it.",
    controls: [],
    jsx: `export function TideCard() {
  return <section className="tide"><h2>Rising until 14:20</h2>
    <svg viewBox="0 -262 720 300" aria-hidden="true"><path className="line" d="M${pts.join(" L")}" />
      <line x1="${nx.toFixed(1)}" x2="${nx.toFixed(1)}" y1="38" y2="${ny.toFixed(1)}" /><circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="8" />
      <text x="${(nx - 16).toFixed(1)}" y="${(ny - 14).toFixed(1)}" textAnchor="end">3.3 m now</text><text x="430" y="-206" textAnchor="middle">14:20</text><text className="in" x="243" y="14" textAnchor="middle">08:06</text><text className="in" x="616" y="14" textAnchor="middle">20:31</text></svg></section>;
}
`,
    css: `.tide{padding:24px 0 0;color:#fff;background:linear-gradient(#0a1c3066,#0000 45%),${water("day")} 0 100%/100% auto}.tide h2{font-size:24px;font-weight:500;letter-spacing:-.025em;padding:0 28px}.tide svg{position:absolute;left:0;bottom:0;width:100%;height:auto}.line{fill:none;stroke:#f2fffa;stroke-width:2.5}.tide line{stroke:#fff;stroke-width:1.5}.tide circle{fill:#17211f;stroke:#fff;stroke-width:3}.tide text{font:500 15px Geist,sans-serif;fill:#17211f}.tide text.in{fill:#fff}
`,
  },
  c: {
    title: "Next tide first", summary: "One answer, very large. The rest waits under it.",
    controls: [],
    jsx: `export function TideCard() {
  return <section className="tide"><h2>High water at</h2><strong>14:20</strong><p>In 2 h 40 min, then low at 20:31</p></section>;
}
`,
    css: `.tide{background:linear-gradient(90deg,#04262e66,#0000 70%),${water("shore")} 100% 50%/cover;color:#fff;padding:28px 32px}.tide h2{font-size:18px;font-weight:400}.tide strong{display:block;font-size:clamp(110px,15vw,216px);font-weight:500;letter-spacing:-.065em;line-height:1;margin:18px 0 0 -8px}.tide p{position:absolute;left:32px;right:32px;bottom:28px}@media(max-width:700px){.tide{background-position:0 0,70% 50%}}
`,
  },
} as const;
