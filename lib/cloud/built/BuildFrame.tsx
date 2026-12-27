"use client";

import { useEffect, useRef } from "react";
import { prepare, type BuiltFile } from "./prepare";
import { bootstrap, frameSandbox } from "./runtime";

export function BuildFrame({ files, theme, width }: {
  files: BuiltFile[]; theme: "light" | "dark"; width: number;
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
    sandbox={frameSandbox} referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'" />;
}
