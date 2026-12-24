import { parse } from "acorn";
import { staticEntry, staticPreview } from "../runner/static";
import { unsupported, type Binding, type InstrumentSession } from "./bindings";
import type { InstrumentProgram } from "./types";

// One standalone canvas, one inline classic script. Anything that relies on a
// page, external assets or multiple layers stays on the cloud browser. This is
// capability detection, not a way to make page JS safe. Everything emitted here
// must remain inside a disposable, opaque, network-disabled worker.
function standalone(html: string) {
  if (html.length > 300_000) unsupported();
  const segments = html.split(/<\/?script\b/i);
  if (segments.length !== 3 || !/^\s*>/.test(segments[1]) || !/^\s*>/.test(segments[2])) unsupported();
  const document = segments[0] + segments[2].replace(/^\s*>/, "");
  const script = segments[1].replace(/^\s*>/, "");
  if (
    !/\.getContext\s*\(\s*["'](?:2d|webgl2?)["']/.test(script) ||
    /\b(?:fetch|new\s+Image|setTimeout|setInterval|addEventListener|import|__studio\w*|async|await)\b/.test(
      script.replace(/__studio_slot_\d+/g, ""),
    )
  )
    unsupported();
  if (
    /<(?!\/?(?:html|head|body|meta|title|style|canvas)\b|!doctype\b)/i.test(document) ||
    /\b(?:filter|transform|opacity|animation|background-image|url)\s*[:(]/i.test(document)
  )
    unsupported();
  const canvases = document.match(/<canvas\b[^>]*>/gi);
  if (canvases?.length !== 1) unsupported();
  const attrs = canvases[0];
  const id = /\sid\s*=\s*["']([A-Za-z][\w-]{0,80})["']/i.exec(attrs)?.[1];
  const width = Number(/\swidth\s*=\s*["']?(\d+)["']?(?=\s|>)/i.exec(attrs)?.[1]);
  const height = Number(/\sheight\s*=\s*["']?(\d+)["']?(?=\s|>)/i.exec(attrs)?.[1]);
  if (!id || ![640, 1280].includes(width) || height !== (width * 5) / 8) unsupported();
  return { id, width, height, script };
}

export function canvasProgram(binding: Binding, session: InstrumentSession): InstrumentProgram {
  const path = staticEntry(session.rootPath, session.route);
  if (!path || !session.paths.includes(path)) unsupported();
  const html = staticPreview(binding.marked, path).content.toString("utf8");
  const { id, width, height, script } = standalone(html);
  const { controls } = binding;
  const { body } = parse(script, { ecmaVersion: "latest" });
  const loop = /\brequestAnimationFrame\b/.test(script);
  if (/\b(?:webgl2?|WebGL\w*)\b/.test(script) && !loop) unsupported();
  let bodySource = "";
  const updates: string[] = [];
  if (loop) {
    // Bind numeric parameters inside callbacks. A top-level literal can also be
    // updated in the same closure. Keep the GPU context and app state alive.
    for (const statement of body) {
      const code = script.slice(statement.start, statement.end);
      if (!code.includes("__studio_slot_")) {
        bodySource += code + "\n";
        continue;
      }
      const declaration =
        statement.type === "VariableDeclaration" && statement.declarations.length === 1
          ? statement.declarations[0]
          : undefined;
      const init = declaration?.init;
      if (
        declaration?.id.type === "Identifier" &&
        init?.type === "Identifier" &&
        init.name.startsWith("__studio_slot_")
      ) {
        const name = declaration.id.name;
        const expression = binding.bind(script.slice(init.start, init.end));
        bodySource += "let " + name + " = " + expression + ";\n";
        updates.push(name + " = " + expression + ";");
      } else if (
        statement.type === "FunctionDeclaration" ||
        init?.type === "ArrowFunctionExpression" ||
        init?.type === "FunctionExpression" ||
        /^\s*(?:window\.)?requestAnimationFrame\s*\(/.test(code)
      ) {
        bodySource += binding.bind(code) + "\n";
      } else unsupported();
    }
  } else bodySource = binding.bind(script);

  const source = `(__studioCanvas, __studioValues) => {
    "use strict";
    const innerWidth = 1280, innerHeight = 800, devicePixelRatio = 1;
    const __studioId = ${JSON.stringify(id)};
    const document = {
      getElementById: name => name === __studioId ? __studioCanvas : null,
      querySelector: q => q === "canvas" || q === "#" + __studioId ? __studioCanvas : null,
    };
    let __studioTime = 0, __studioNext = 0;
    const __studioQueue = new Map();
    const requestAnimationFrame = cb => {
      if (__studioQueue.size >= 16) throw Error();
      __studioQueue.set(++__studioNext, cb);
      return __studioNext;
    };
    const cancelAnimationFrame = id => __studioQueue.delete(id);
    const performance = { now: () => __studioTime };
    const window = { document, innerWidth, innerHeight, devicePixelRatio, requestAnimationFrame, cancelAnimationFrame, performance };
    const __studioKeys = ${JSON.stringify(controls)};
    let __studioLast, __studioSync;
    function __studioInit() {
      ${bodySource}
      return () => { ${updates.join("\n")} };
    }
    return timeMs => {
      __studioTime = timeMs;
      if (!__studioLast || __studioKeys.some((k,i) => __studioValues[k] !== __studioLast[i])) {
        if (${loop} && __studioSync) __studioSync();
        else {
          __studioCanvas.width = ${width};
          __studioCanvas.height = ${height};
          __studioSync = __studioInit();
        }
        __studioLast = __studioKeys.map(k => __studioValues[k]);
      }
      const batch = [...__studioQueue.values()];
      __studioQueue.clear();
      for (const cb of batch) cb(timeMs);
      if (__studioCanvas.width !== ${width} || __studioCanvas.height !== ${height}) throw Error();
      return true;
    };
  }`;
  parse("(" + source + ")", { ecmaVersion: "latest" });
  return { kind: "canvas", source, controls, width, height, canvasSelector: "#" + id, timeMs: 0, isSeekable: false };
}
