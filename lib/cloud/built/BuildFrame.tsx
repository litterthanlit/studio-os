"use client";

import { useEffect, useRef } from "react";
import { parse } from "es-module-lexer/js";
import { bootstrap } from "./runtime";

type File = { path: string; data: string };

// A blob URL has no parent directory. Resolve module specifiers before moving
// scripts into the frame so relative imports (including cycles) use its import map.
function prepare(file: File) {
  if (!/\.m?js$/i.test(file.path)) return file;
  const bytes = Uint8Array.from(atob(file.data), c => c.charCodeAt(0));
  const source = new TextDecoder().decode(bytes);
  const base = new URL(file.path, "https://build.invalid/");
  try {
    let code = "", cursor = 0;
    for (const { s, e, n, d } of parse(source)[0]) {
      if (d === -2 && /^\.url\b/.test(source.slice(e, e + 5))) {
        // A bundled new URL("./image.svg", import.meta.url) needs the original
        // directory too, including when a lazy chunk resolves its own assets.
        code += source.slice(cursor, s) + JSON.stringify(base.href);
        cursor = e + 4;
        continue;
      }
      if (!n || !/^(?:\.\.?\/|\/)/.test(n)) continue;
      const resolved = new URL(n, base);
      if (resolved.origin !== base.origin) continue;
      const name = (resolved.origin + resolved.pathname).replaceAll("'", "%27");
      code += source.slice(cursor, s) + (d === -1 ? name : JSON.stringify(name));
      cursor = e;
    }
    if (cursor) return { path: file.path, code: code + source.slice(cursor) };
  } catch {
    // Let the browser handle classic scripts and future syntax as written.
  }
  return file;
}

export function BuildFrame({ files, theme, width }: {
  files: File[]; theme: "light" | "dark"; width: number;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current!;
    // Without allow-same-origin every srcdoc has a unique opaque origin. It
    // hands us its private port before we transfer any bytes or run project JS.
    function ready(event: MessageEvent) {
      if (event.source !== frame.contentWindow || event.origin !== "null" ||
          event.data !== "studio-build-ready" || event.ports.length !== 1) return;
      window.removeEventListener("message", ready);
      const [port] = event.ports;
      port.postMessage({ files: files.map(prepare), theme });
      port.close();
    }
    window.addEventListener("message", ready);
    frame.srcdoc = bootstrap;
    return () => window.removeEventListener("message", ready);
  }, [files, theme]);
  return <iframe key={theme} ref={ref} title="Interactive preview" width={width}
    style={{ display: "block", width: "100%", height: "100%", border: 0 }}
    sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'" />;
}
