import type { Locator } from "playwright";

// One clock across the owner and its opaque frame. Count distinct *computed*
// sizes at animation frames, not pointer events or the slider's label.
type Sample = { at: number; px: number };
export type Probe = Window & { samples: Sample[]; inputs: Sample[]; clickAt: number; downAt: number; upAt: number; writes: number };
export function probe() {
  const w = window as unknown as Probe;
  w.samples = [];
  w.inputs = [];
  if (window === window.top || window.frameElement?.getAttribute("title") === "Screen editor") {
    addEventListener("click", () => { w.clickAt = performance.timeOrigin + performance.now(); }, true);
    addEventListener("pointerdown", () => { w.writes = 0; w.downAt = performance.timeOrigin + performance.now(); }, true);
    addEventListener("pointerup", () => { w.upAt = performance.timeOrigin + performance.now(); }, true);
    for (const method of ["setItem", "removeItem", "clear"] as const) {
      Reflect.set(Storage.prototype, method, new Proxy(Storage.prototype[method], {
        apply(original, self, args) {
          if (w.downAt > (w.upAt ?? 0)) w.writes++;
          return Reflect.apply(original, self, args);
        },
      }));
    }
    addEventListener("input", e => {
      const field = e.target as HTMLInputElement;
      if (field.getAttribute("aria-label") === "Type size value")
        w.inputs.push({ at: performance.timeOrigin + performance.now(), px: Number(field.value) });
    }, true);
  } else {
    void (async () => {
      for (;;) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const el = document.querySelector("h1");
        if (el && el.offsetHeight && document.fonts.status === "loaded") {
          const px = parseFloat(getComputedStyle(el).fontSize);
          if (w.samples.at(-1)?.px !== px) w.samples.push({ at: performance.timeOrigin + performance.now(), px });
        }
      }
    })();
  }
}
export async function painted(title: Locator, px: number) {
  return title.evaluate(async (_, px) => {
    for (let i = 0; i < 180; i++) {
      const last = (window as unknown as Probe).samples.at(-1);
      if (last?.px === px) return last.at;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error("Missing frame at " + px + "px. Saw " + JSON.stringify((window as unknown as Probe).samples.slice(-5)));
  }, px);
}
