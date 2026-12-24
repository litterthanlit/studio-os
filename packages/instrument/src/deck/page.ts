import type { Deck } from "./main";

/** The page a person plays in: the app, and one rail under it. Nothing ever lies over the artwork. */
export const deckPage = (deck: Deck, script: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${text(deck.sheet.title)}</title><style>${css}</style></head><body>
<script>globalThis.__deck=${JSON.stringify(deck).replace(/</g, "\\u003c")}</script><script>${script}</script></body></html>`;

const text = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

const css = `
:root{color-scheme:dark;--ground:#111113;--group:#232327;--ink:#f4f4f5;--quiet:#a1a1aa;--line:#3f3f46;--ring:rgb(172 181 255/.9)}
*{box-sizing:border-box;margin:0}
html,body{height:100%;overflow:hidden;background:var(--ground);color:var(--ink);font:500 14px/1 Geist,ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
body{display:grid;grid-template-rows:minmax(0,1fr) auto}
iframe{width:100%;height:100%;border:0;display:block}
.rail{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:24px;height:64px;padding:0 max(16px,env(safe-area-inset-right)) 0 max(16px,env(safe-area-inset-left));user-select:none;-webkit-user-select:none}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
:focus{outline:none}:focus-visible{outline:2px solid var(--ring);outline-offset:2px}.hand :focus-visible{outline:none}
.tries{display:flex;gap:6px;align-items:center;overflow-x:auto;scrollbar-width:none;padding:4px}
.try{position:relative;flex:none;width:44px;height:28px;border-radius:4px;overflow:hidden;background:var(--group);color:var(--quiet);display:grid;place-items:center;touch-action:none}
.try canvas{width:100%;height:100%;object-fit:cover;opacity:.7;transition:opacity .15s}
.try:hover canvas,.try[aria-pressed=true] canvas{opacity:1}
.try[aria-pressed=true]{box-shadow:0 0 0 2px var(--ground),0 0 0 3.5px var(--ink)}
.try:first-child{margin-right:6px}
.try.kept::after{content:"";position:absolute;right:4px;bottom:4px;width:6px;height:6px;border-radius:50%;background:var(--ink);box-shadow:0 0 0 2px var(--ground)}
.try.more{background:none}.try.more:hover{color:var(--ink);background:var(--group)}
.words{display:flex;gap:4px;justify-content:center}
.word{position:relative;padding:14px 14px 18px;border-radius:8px;color:var(--ink);opacity:var(--near,1);cursor:ew-resize;touch-action:none;white-space:nowrap;transition:opacity .25s;container-type:normal}
.word b{position:absolute;left:14px;right:14px;bottom:9px;height:1px;background:var(--line);container-type:inline-size}
.word i{position:absolute;left:calc(50% - 2.5px);top:-2px;width:5px;height:5px;border-radius:50%;background:var(--quiet)}
.word:hover b{background:var(--quiet)}.word.moved i,.word:hover i,.word.held i{background:var(--ink)}
.playing .word,.playing .tries,.playing .ends{opacity:.18}.playing .word:is(:active,.held){opacity:1}
.playing .word:active b{opacity:0}
.line{position:absolute;inset:auto 0 0 0;height:12px;opacity:0;pointer-events:none;transition:opacity .12s}
.line.on{opacity:1}
.line::before{content:"";position:absolute;left:0;right:0;bottom:6px;height:1px;background:var(--line)}
.line::after{content:"";position:absolute;left:0;bottom:2px;width:1px;height:9px;background:var(--quiet);transform:translateX(var(--zero,50vw))}
.line i{position:absolute;left:-4px;bottom:2px;width:9px;height:9px;border-radius:50%;background:var(--ink);transform:translateX(var(--x,50vw))}
.ends{display:flex;gap:4px;align-items:center;justify-content:flex-end;transition:opacity .15s}
.text,.icon{height:36px;border-radius:8px;color:var(--quiet)}.text{padding:0 12px;touch-action:none}.icon{width:36px;display:grid;place-items:center}
.text:hover,.icon:hover:enabled{color:var(--ink);background:var(--group)}.text.on{color:var(--ink);background:var(--group)}
.icon:disabled{opacity:.3;cursor:default}
.ink{height:36px;min-width:64px;padding:0 16px;margin-left:8px;border-radius:8px;background:var(--ink);color:#18181b;transition:opacity .15s}.ink:disabled{background:var(--group);color:var(--quiet);cursor:default}
.note{position:fixed;right:16px;bottom:76px;width:min(340px,calc(100vw - 32px));max-height:50vh;overflow:auto;padding:14px 16px;border-radius:10px;background:var(--group);font-weight:400;line-height:1.45;box-shadow:0 8px 32px rgb(0 0 0/.4)}
.note ul{list-style:none;padding:0;margin-top:8px;font-size:13px;color:var(--quiet)}.note li{display:flex;justify-content:space-between;gap:16px;padding:3px 0}.note li span:last-child{color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap}.note .more{margin-top:4px;font-size:13px;color:var(--quiet)}
@media(max-width:900px){.rail{grid-template-columns:minmax(0,1fr) auto;height:auto;gap:0 8px;padding-block:4px max(8px,env(safe-area-inset-bottom))}.words{grid-column:1/-1;grid-row:1;justify-content:safe center;overflow-x:auto;scrollbar-width:none}.word{padding-inline:12px}.word b{left:12px;right:12px}.try{width:52px;height:34px}.text,.icon,.ink{height:44px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
`;
