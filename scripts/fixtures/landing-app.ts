import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The app in the landing page’s pictures: a small beat maker, and three ideas for one of its parts.
 * Their surfaces follow Matter UI (https://github.com/litterthanlit/litt.md): pads after Depth, the wheel after Device, the knobs after Rack.
 */
const font = readFileSync(path.join(process.cwd(), "node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2")).toString("base64");

export const css = `@font-face{font-family:Geist;src:url(data:font/woff2;base64,${font});font-weight:100 900}
*{box-sizing:border-box;margin:0}
body{font:400 15px/1.5 Geist,sans-serif;color:#18181b;background:#f1f1f2;-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
button{font:inherit;color:inherit;border:0;padding:0;background:none}
.page{max-width:1160px;margin:0 auto;padding:28px 40px 60px}
.top{display:flex;align-items:center;gap:28px;height:44px;font-size:14px}
.top b{font-weight:600;font-size:17px;letter-spacing:-.02em;margin-right:auto}
.top a{color:#62626b;text-decoration:none}.top a.on{color:#18181b;font-weight:500}
.where{display:flex;align-items:baseline;gap:14px;margin:34px 0 20px}
h1{font-size:34px;font-weight:500;letter-spacing:-.035em;line-height:1.1}
.where span{color:#62626b}
.main{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(0,1fr);gap:20px}
.side{display:grid;gap:12px;align-content:start}
.track,.part,.beat{background:#fff;box-shadow:0 0 0 1px #0d10140a,0 1px 2px #0d10140d,0 8px 20px -10px #0d10141f}
.track{border-radius:14px;padding:16px 18px;display:grid;gap:2px}
.track b{font-weight:500}.track span{color:#62626b;font-size:14px}
.go{height:46px;border-radius:12px;background:linear-gradient(#36363b,#18181b);color:#fff;font-weight:500;box-shadow:inset 0 1px 0 #ffffff33,0 1px 2px #0d101440}
.parts{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-top:20px}
.part{border-radius:14px;padding:16px 18px;color:#62626b;font-size:14px}.part b{display:block;color:#18181b;font-weight:500;font-size:15px}
.beat{border-radius:20px;height:360px;overflow:hidden;position:relative}
@media(max-width:700px){.page{padding:14px 16px 40px}.where{margin:18px 0 14px;display:block}h1{font-size:28px}.main{grid-template-columns:minmax(0,1fr)}.top a{display:none}.beat{height:300px}.parts{grid-template-columns:1fr 1fr}}
`;
const plainCss = `.beat{padding:24px 28px}.beat h2{font-size:16px;font-weight:500;margin-bottom:14px}.beat label{display:flex;align-items:center;justify-content:space-between;height:64px;border-top:1px solid #ececee}.beat input{width:132px;height:36px;border:1px solid #d9d9dd;border-radius:6px;padding:0 10px;font:inherit}
`;
const plain = `const settings = [["Tempo", 92], ["Swing", 58], ["Filter", 3400], ["Echo", 42]];
export function BeatCard() {
  return <section className="beat"><h2>Beat settings</h2>
    {settings.map(([name, value]) => <label key={name}>{name}<input defaultValue={value} /></label>)}
  </section>;
}
`;
export const APP = {
  "src/app.jsx": `import { createRoot } from "react-dom/client";
import { BeatCard } from "./beat-card";
const tracks = [["Drums", "Playing"], ["Bass", "Playing"], ["Voice", "Take 3, muted"]];
const parts = [["Intro", 4], ["Verse", 16], ["Hook", 8], ["Bridge", 8], ["Outro", 4]];
function App() {
  return <div className="page">
    <header className="top"><b>Half Time</b><a className="on">Loop</a><a>Takes</a><a>Library</a></header>
    <div className="where"><h1>Night bus</h1><span>A minor, 4 bars</span></div>
    <div className="main"><BeatCard /><aside className="side">
      {tracks.map(([name, state]) => <div className="track" key={name}><b>{name}</b><span>{state}</span></div>)}
      <button className="go">Export loop</button></aside></div>
    <div className="parts">{parts.map(([name, bars]) => <div className="part" key={name}><b>{name}</b>{bars} bars</div>)}</div>
  </div>;
}
createRoot(document.querySelector("#root")).render(<App />);
`,
  "src/beat-card.jsx": plain,
  "src/app.css": css + plainCss,
};
const play = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z" fill="currentColor" /></svg>`;
export const ideas = {
  a: {
    title: "Pads", summary: "Tap the beat in. Blue pads play.",
    controls: [{ id: "round", name: "Corners", unit: "px", min: 2, max: 24, step: 1, start: 9, more: "rounder", less: "squarer" }, { id: "gap", name: "Gap", unit: "px", min: 3, max: 12, step: 1, start: 7, more: "looser", less: "tighter" }],
    jsx: `const lanes = [["Kick", "x..x..x."], ["Snare", "..x...x."], ["Hat", "x.xxx.xx"], ["Clap", "....x..x"]];
export function BeatCard() {
  return <section className="beat">
    <header><p className="bpm"><strong>92</strong> BPM</p><button className="key" aria-label="Slower">−</button><button className="key" aria-label="Faster">+</button><button className="key play" aria-label="Play">${play}</button></header>
    <div className="lanes">{lanes.map(([name, steps]) => <div className="lane" key={name}><span>{name}</span>
      {[...steps].map((step, i) => <button key={i} aria-label={name + " " + (i + 1)} aria-pressed={step === "x"} className={i === 4 ? "pad now" : "pad"} />)}</div>)}</div>
  </section>;
}
`,
    css: `.beat{padding:22px 24px 24px;display:grid;grid-template-rows:auto 1fr;gap:18px}
.beat header{display:flex;align-items:center;gap:10px}.bpm{margin-right:auto;color:#62626b;font-size:15px}.bpm strong{color:#18181b;font-size:46px;font-weight:600;letter-spacing:-.045em;line-height:1;margin-right:4px}
.key{width:42px;height:42px;border-radius:50%;display:grid;place-items:center;font-size:21px;line-height:1;background:linear-gradient(#fff 48%,#ececf1);box-shadow:0 0 0 1px #0d101414,0 2px 5px #0d10141f,inset 0 1px 0 #fff}
.key.play{width:48px;height:48px;color:#fff;background:linear-gradient(#5b8df0,#1a56dc 52%,#1148c4);box-shadow:0 0 0 1px #0f43b8,0 7px 16px -3px #1a56dc80,inset 0 1px 0 #ffffff8c}.key svg{width:19px}
.lanes{display:grid;gap:var(--tune-gap, 7px)}.lane{display:grid;grid-template-columns:52px repeat(8,1fr);gap:var(--tune-gap, 7px);align-items:stretch}.lane span{align-self:center;color:#62626b;font-size:14px}
.pad{border-radius:var(--tune-round, 9px);background:linear-gradient(#ebebee,#f5f5f7);box-shadow:inset 0 1px 2px #0d101417,inset 0 -1px 0 #fff}.pad.now{background:linear-gradient(#dcdce1,#e8e8ec)}
.pad[aria-pressed=true]{background:linear-gradient(#5487ee,#1d5ae0 45%,#154dcc);box-shadow:0 0 0 1px #1148c4,0 4px 9px -2px #1a56dc66,inset 0 1px 0 #ffffff80}
.pad.now[aria-pressed=true]{background:linear-gradient(#a9c5ff,#4f86f7 50%,#3a74ee);box-shadow:0 0 0 1px #2a63dd,0 5px 18px #3a74ee99,inset 0 1px 0 #ffffffb3}
@media(max-width:700px){.beat{padding:16px;gap:14px}.lane{grid-template-columns:42px repeat(8,1fr)}.lane span{font-size:13px}.bpm strong{font-size:40px}}
`,
  },
  b: {
    title: "One wheel", summary: "Turn for tempo, press for play. Nothing else.",
    controls: [],
    jsx: `const marks = Array.from({ length: 49 }, (_, i) => -132 + i * 5.5);
export function BeatCard() {
  return <section className="beat">
    <div className="read"><p><i />Playing</p><strong>92</strong><span>BPM</span></div>
    <div className="wheel"><svg viewBox="-150 -150 300 300" aria-hidden="true">{marks.map((turn) => <line key={turn} y1="-143" y2={turn % 33 ? -135 : -131} transform={"rotate(" + turn + ")"} className={turn <= 22 ? "on" : ""} />)}</svg>
      <div className="disc"><b /><button className="press" aria-label="Pause"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h3v10H4zM9 3h3v10H9z" fill="currentColor" /></svg></button></div></div>
  </section>;
}
`,
    css: `.beat{background:linear-gradient(#f0f1f4,#d6dadf);box-shadow:inset 0 1px 0 #fff,inset 0 0 0 1px #0d10140f,0 10px 24px -10px #0d101440}
.read{position:absolute;left:36px;top:32px;bottom:30px;display:flex;flex-direction:column}.read p{display:flex;align-items:center;gap:9px;color:#3f4148;margin-bottom:auto}.read i{width:9px;height:9px;border-radius:50%;background:#ff6a1f;box-shadow:0 0 0 1px #c9480c,0 0 10px #ff6a1fb3,inset 0 1px 1px #ffffff99}
.read strong{font-size:104px;font-weight:500;letter-spacing:-.06em;line-height:.95;margin-left:-5px}.read span{color:#50525a;font-size:17px}
.wheel{position:absolute;right:28px;top:50%;width:312px;aspect-ratio:1;translate:0 -50%;display:grid;place-items:center}.wheel>svg{position:absolute;inset:0}.wheel line{stroke:#a3a8b0;stroke-width:2;stroke-linecap:round}.wheel line.on{stroke:#18181b}
.disc{width:78%;aspect-ratio:1;border-radius:50%;display:grid;place-items:center;position:relative;background:radial-gradient(circle at 50% 12%,#45464d,#1f2024 46%,#141518);box-shadow:0 0 0 7px #c3c7ce,0 0 0 8px #aeb3bb,0 9px 0 0 #fff9,0 22px 34px -8px #0d101480,inset 0 2px 1px #ffffff40,inset 0 -3px 4px #0009}
.disc:before{content:"";position:absolute;inset:0;border-radius:50%;background:repeating-radial-gradient(circle,#ffffff09 0 1px,#0000 1px 4px),conic-gradient(from 20deg,#ffffff17,#0000 14% 36%,#ffffff12 50%,#0000 64% 86%,#ffffff17)}
.disc b{position:absolute;inset:0;rotate:22deg}.disc b:before{content:"";position:absolute;left:50%;top:15px;width:5px;height:27px;margin-left:-2.5px;border-radius:9px;background:#ff6a1f;box-shadow:0 0 12px #ff6a1f99}
.press{position:relative;width:88px;height:88px;border-radius:50%;color:#f4f4f5;display:grid;place-items:center;background:linear-gradient(#3b3c42,#1c1d20);box-shadow:0 0 0 1px #08080a,0 6px 12px #0009,inset 0 1px 0 #ffffff4d}.press svg{width:26px}
@media(max-width:700px){.wheel{width:210px;right:12px}.read{left:22px}.read strong{font-size:68px}}
`,
  },
  c: {
    title: "A rack", summary: "Every sound gets its own knob.",
    controls: [],
    jsx: `const knobs = [["Filter", "3.4 kHz", .56, "#e2590c", "#ffd0b0"], ["Echo", "42%", .42, "#0b74b8", "#b4e0ff"], ["Swing", "58%", .58, "#08806c", "#a9ecdc"], ["Drive", "+6 dB", .3, "#7a4bd0", "#dccbff"]];
const at = (part, r) => { const a = (part * 270 - 225) * Math.PI / 180; return (Math.cos(a) * r).toFixed(2) + " " + (Math.sin(a) * r).toFixed(2); };
const arc = (part) => "M" + at(0, 50) + " A50 50 0 " + (part * 270 > 180 ? 1 : 0) + " 1 " + at(part, 50);
export function BeatCard() {
  return <section className="beat">
    <header><p>92 <span>BPM</span></p><button className="on">Dusty</button><button>Clean</button><button>Dub</button><button className="keep">Freeze</button></header>
    <div className="rack">{knobs.map(([name, value, part, ink, tint]) => <div className="cell" key={name}><span style={{ background: tint }}>{name}</span>
      <svg viewBox="-58 -58 116 116" aria-hidden="true"><path d={arc(1)} className="rest" /><path d={arc(part)} style={{ stroke: ink }} /><circle r="38" className="cap" /><path d={"M" + at(part, 17) + " L" + at(part, 34)} className="hand" /></svg>
      <b>{value}</b></div>)}</div>
  </section>;
}
`,
    css: `.beat{background:#d3d3d4;border-radius:10px;box-shadow:inset 0 0 0 1px #9c9c9f,inset 0 2px 0 #ececed,0 10px 24px -10px #0d101440;display:grid;grid-template-rows:auto 1fr}
.beat header{display:flex;align-items:center;gap:7px;padding:14px 16px;border-bottom:1px solid #a9a9ac}.beat header p{margin-right:auto;font-size:25px;font-weight:500;letter-spacing:-.03em;line-height:1}.beat header p span{font-size:14px;letter-spacing:0;color:#4b4b50}
.beat header button{height:36px;padding:0 13px;border-radius:3px;background:#ececed;box-shadow:inset 0 0 0 1px #a0a0a3,inset 0 2px 0 #fff;font-size:14px;font-weight:500}.beat header .on{background:#18181b;color:#fff;box-shadow:none}.beat header .keep{background:#ffc933;box-shadow:inset 0 0 0 1px #a27a08,inset 0 2px 0 #ffe38f;margin-left:7px}
.rack{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:12px}.cell{background:#c8c8ca;border-radius:4px;box-shadow:inset 0 0 0 1px #a9a9ac,inset 0 2px 0 #dcdcdd;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:18px 6px 20px}
.cell span{border-radius:3px;padding:2px 9px;font-size:14px;font-weight:500}.cell svg{width:118px;max-width:100%;overflow:visible}.cell path{fill:none;stroke-width:6}.cell .rest{stroke:#a2a2a6}.cell b{font-weight:500;font-size:18px}
.cap{fill:#e6e6e7;stroke:#8d8d91;filter:drop-shadow(0 5px 4px #0d101459) drop-shadow(0 -1px 0 #fff)}.cell .hand{stroke:#18181b;stroke-width:4;stroke-linecap:round}
@media(max-width:700px){.beat header button:not(.on,.keep){display:none}.rack{gap:5px;padding:8px}.cell b{font-size:14px}.cell span{font-size:12px;padding:2px 5px}}
`,
  },
} as const;
