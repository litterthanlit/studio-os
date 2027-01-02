// Writes the page a component runs in. Its rules cover requests. The rest of this file covers what a rule can't.
import { createHash } from "node:crypto";
import { parse, type Options, type Program } from "acorn";
import { defined, inPage, type Piece } from "./source/pieces";

/** What a build says about its page. None of it is trusted, and none of it is markup. */
export type PageParts = {
  /** Attributes of the app's own <html> and <body>, where its themes hang. */
  html: string;
  body: string;
  styles: string[];
  /** Studio's own runtime. It comes first, so an edit wins over every other rule. See page/runtime.ts. */
  runtime: string;
  /** Scripts written into the app's own page. One that can't run here is left out. */
  scripts: string[];
  /** The component and everything it uses from the start, as one module. */
  main: string;
};
/** Code a page can be handed once it runs, and what has to be there before it. */
export type LaterScript = Pick<Piece, "name" | "needs"> & { script: string };

/**
 * Taken away before any other code runs. WebRTC ignores every content policy, and would carry data out.
 * A frame inside the page is a fresh window, so every script the page may run has to start with this.
 */
const GONE = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "WebTransport"];
const GIVE_UP = GONE.map((n) => `Object.defineProperty(globalThis,'${n}',{value:void 0,writable:false,configurable:false});`).join("");
const CLOSE = "\n})();";

/**
 * Puts the code in a function after GIVE_UP. A declaration takes effect before the first line of the scope it
 * is in, so code beside GIVE_UP could replace what that uses. In a function of its own it can't, as long as the
 * code doesn't close that function. A parser checks this, for both ways a browser can read a script.
 */
function sealed(code: string): string | undefined {
  // The browser reads these differently inside a page, so they are settled before the check and the digest.
  const inside = code.replace(/\r\n?/g, "\n").replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
  return ["(function(){\n", "(async function(){\n"].map((open) => GIVE_UP + open + inside + CLOSE).find((text) =>
    (["script", "module"] as const).every((sourceType) => {
      const body = read(text, { sourceType, allowImportExportEverywhere: true })?.body;
      const last = body?.at(-1);
      return body?.length === GONE.length + 1 && last?.type === "ExpressionStatement" && last.start === GIVE_UP.length && last.end === text.length
        && last.expression.type === "CallExpression" && last.expression.callee.type === "FunctionExpression" && last.expression.callee.end === text.length - ")();".length;
    }));
}

function read(code: string, options: Omit<Options, "ecmaVersion">): Program | undefined {
  try {
    return parse(code, { ecmaVersion: "latest", ...options });
  } catch {}
}

/** An app's own script, with the names it declares still there for the scripts after it. */
function ownScript(code: string): string | undefined {
  const program = read(code, { sourceType: "script" });
  if (!program) return;
  const functions = program.body.flatMap((s) => s.type === "FunctionDeclaration" ? s.id.name : []);
  const values = program.body.flatMap((s) => s.type === "VariableDeclaration" ? s.declarations.flatMap(({ id }) => id.type === "Identifier" ? id.name : []) : []);
  const share = (names: string[]) => names.length ? `;Object.assign(window,{${[...new Set(names)].join(",")}});` : "";
  const run = `try{${share(functions)}${code}\n${share(values)}}catch{}`;
  // The body isn't there yet when these run, and the ones in the app's body may reach for it.
  return sealed(inPage(code.includes("document.body") ? `addEventListener("DOMContentLoaded",()=>{${run}});` : run));
}

const attributes = (text: string) => [...text.matchAll(/([a-z][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/gi)]
  .map(([, name, a, b, c]) => ` ${name}="${(a ?? b ?? c ?? "").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}"`).join("");
const style = (css: string) => `<style>${css.replace(/<\/(style)/gi, "<\\/$1")}</style>`;

/** The piece as the page may run it, or nothing when its code can't run safely there. */
export const laterScript = (piece: Piece) => sealed(defined(piece));

/** The whole page. It runs exactly the scripts written here and the ones it can be handed `later`, by their digest, and reaches nothing. */
export function writePage({ html, body, styles, runtime, scripts, main }: PageParts, later: LaterScript[] = []): string {
  const allowed = new Set<string>();
  const allow = (text: string) => allowed.add(`'sha256-${createHash("sha256").update(text).digest("base64")}'`);
  const script = (text: string, type = "") => {
    allow(text);
    return `<script${type}>${text}</script>`;
  };
  const first = sealed(runtime), last = sealed(main);
  if (!first || !last) throw new Error("This component’s code can’t run safely in the editor.");
  for (const it of later) allow(it.script);
  const rest = later.length ? [script(sealed(`__studio.expect(${JSON.stringify(Object.fromEntries(later.map(({ name, needs }) => [name, needs])))});`)!)] : [];
  const head = [script(first), ...rest, style("body{margin:0}"), ...styles.map(style), ...scripts.flatMap((s) => { const own = ownScript(s); return own ? script(own) : []; })].join("\n");
  const end = script(last, ' type="module"');
  const policy = `default-src 'none'; script-src ${[...allowed].join(" ")}; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><html${attributes(html)}><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta http-equiv="x-dns-prefetch-control" content="off">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1"><style>@layer studio;</style>${head}</head><body${attributes(body)}><div id="root"></div>${end}</body></html>`;
}
