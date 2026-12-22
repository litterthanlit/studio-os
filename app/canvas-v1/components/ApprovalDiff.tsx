"use client";

import * as React from "react";
import { describeDifference, type Difference, type Pixels } from "@/lib/verify/picture-difference";

type Pair = { target: ArrayBuffer; implementation: ArrayBuffer };

// Reuse the implementation's temporary canvas readback for the overlay.
// Neither original PNG nor the target pixels are modified.
export function highlightChanges(target: Pixels, implementation: Pixels): number | null {
  if (target.width !== implementation.width || target.height !== implementation.height) return null;
  const a = target.data;
  const b = implementation.data;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      changed++;
      b[i] = 220;
      b[i + 1] = 0;
      b[i + 2] = 100;
    } else {
      // Keep unchanged features as a pale grayscale map for orientation.
      const gray = 175 + (a[i] + a[i + 1] + a[i + 2]) / 10;
      b[i] = b[i + 1] = b[i + 2] = gray;
    }
    b[i + 3] = 255;
  }
  return changed;
}

async function readPixels(png: ArrayBuffer, ctx: CanvasRenderingContext2D) {
  const bitmap = await createImageBitmap(new Blob([png], { type: "image/png" }), { imageOrientation: "from-image" });
  try {
    const { width, height } = bitmap;
    ctx.canvas.width = width;
    ctx.canvas.height = height;
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, width, height);
  } finally {
    bitmap.close();
  }
}

async function readPair({ target, implementation }: Pair): Promise<[ImageData, ImageData]> {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas unavailable");
  return [await readPixels(target, ctx), await readPixels(implementation, ctx)];
}

/** Undefined while comparing. Null when this browser cannot compare the pictures. */
export function useDifference(target?: ArrayBuffer | null, implementation?: ArrayBuffer | null): Difference | null | undefined {
  const [found, setFound] = React.useState<Pair & { difference: Difference | null }>();
  React.useEffect(() => {
    if (!target || !implementation) return;
    let cancelled = false;
    void readPair({ target, implementation })
      .then(([a, b]) => describeDifference(a, b), () => null)
      .then((difference) => { if (!cancelled) setFound({ target, implementation, difference }); });
    return () => { cancelled = true; };
  }, [target, implementation]);
  return found?.target === target && found?.implementation === implementation ? found?.difference : undefined;
}

function Overlay({ target, implementation }: Pair) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [count, setCount] = React.useState<number | null>(null);
  const [message, setMessage] = React.useState("Comparing pixels on this device…");
  React.useEffect(() => {
    let cancelled = false;
    async function compare() {
      const [a, b] = await readPair({ target, implementation });
      if (cancelled || !canvas.current) return;
      const changes = highlightChanges(a, b);
      if (changes === null) {
        setMessage("The displayed image sizes differ. Recapture at the approved size.");
        return;
      }
      const output = canvas.current;
      output.width = b.width;
      output.height = b.height;
      const display = output.getContext("2d");
      if (!display) throw new Error("Canvas unavailable");
      display.putImageData(b, 0, 0);
      setCount(changes);
      setMessage(`${changes.toLocaleString()} of ${(b.width * b.height).toLocaleString()} displayed pixels differ.`);
    }
    void compare().catch(() => {
      if (!cancelled) setMessage("This browser could not compare these captures.");
    });
    return () => { cancelled = true; };
  }, [target, implementation]);

  return (
    <figure className="editor-group mt-2 p-2">
      <figcaption role="status" className="mb-1">
        {message}{count ? " Changes appear in pink against the pale gray screen." : ""}
      </figcaption>
      <canvas ref={canvas} hidden={count === null} role="img" aria-label="Pixel differences between approval and implementation"
        className="mx-auto max-h-[44dvh] max-w-full object-contain" />
    </figure>
  );
}

export function ApprovalDiff({ target, implementation }: Pair) {
  const [selected, setSelected] = React.useState<Pair | null>(null);
  const open = selected?.target === target && selected.implementation === implementation;
  return (
    <div className="text-xs">
      <button type="button" aria-expanded={open} onClick={() => setSelected(open ? null : { target, implementation })}
        className="editor-field min-h-7 cursor-pointer px-2 py-1 focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]">
        {open ? "Hide pixel differences" : "Show pixel differences"}
      </button>
      {open && <Overlay target={target} implementation={implementation} />}
    </div>
  );
}
