# A live canvas in Studio

Studio can play a small, self-contained drawing from your app. Keep the renderer in one shared module so a fresh preview and the editor run the same code. The app still has to work in the private cloud browser before anyone can play.

## A module for an existing app

Put `studio.live.js` in the selected app root or its `src/` directory. This is an optional browser ES module. It needs one canvas, a single local route and the two exports below. The drawing code must be self-contained. No imports, DOM, requests or external assets.

```js
export const instrument = {
  version: 1,
  route: "/",
  canvas: "#field",
  width: 1280,
  height: 800,
  seekable: true,
  controls: { spread: 48, seed: 7 },
  ranges: { spread: [4, 240, 1], seed: [0, 1000, 1] }
}

export function mountStudio(canvas, values) {
  const ctx = canvas.getContext("2d")
  return timeMs => {
    ctx.fillStyle = "#131313"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = "#e7e5df"
    for (let i = 0; i < 80; i++) {
      const phase = i * 0.19 + values.seed + timeMs / 700
      ctx.fillRect(i * 16, 400 + values.spread * Math.cos(phase), 11, 11)
    }
    return true
  }
}
```

Keep exactly those two exports in that order. Put helper functions inside the mount closure. Supported canvas sizes are 1280 × 800 and 640 × 400. The route and the canvas ID must match the running app.

Use one to eight numeric controls. A range gives the minimum, maximum and step, in that order. Use simple identifiers for keys and ordinary decimal numbers such as `1` and `0.5`. Studio only suggests values it can write back with identical source bytes. Return true after drawing a complete frame. A shader still compiling can return false. Keep buffers and programs in the mount closure. Read current values during each draw and never mutate them.

The app should import that same file. Give the canvas the exact ID and dimensions above, and let it fill the viewport with no overlays. A minimal entry looks like this.

```js
import { instrument, mountStudio } from "./studio.live.js"
const canvas = document.querySelector(instrument.canvas)
canvas.width = instrument.width
canvas.height = instrument.height
const draw = mountStudio(canvas, instrument.controls)
const clock = globalThis.__studioTimeMs
function tick(now) {
  const frozen = Number.isInteger(clock)
  const ready = draw(frozen ? clock : now)
  if (ready) {
    if (frozen) canvas.dataset.studioTimeMs = String(clock)
    document.body.setAttribute("aria-busy", "false")
  }
  if (!frozen || !ready) requestAnimationFrame(tick)
}
requestAnimationFrame(tick)
```

Only declare `seekable: true` if drawing the same values and time on a fresh page reproduces those pixels without simulating earlier frames. A random seed belongs in the controls. Keep time in integer milliseconds. Use `seekable: false` for feedback, history-dependent simulations and interactive drawing. In that case Studio replays only the source parameters.

For a timed capture, draw at `globalThis.__studioTimeMs`, including when it is zero. Set the canvas's `data-studio-time-ms` attribute to that exact integer only after the draw succeeds. Keep the picture still. Studio checks the same visible, full-screen canvas and its timestamp immediately before and after the screenshot. A missing or mismatched timestamp stops the save. This check helps catch incompatible apps. Approval still requires an independent render.

## Consent and verification

Confirm the renderer file for this screen, then press **Play**. The private response contains the selected module for a disposable worker inside an opaque sandbox. Browser rendering is interactive and can vary by GPU. **Capture** saves the private browser's render at the chosen values, reusing an existing frame when nothing changed. Final approval requires a separate clean render of the same source revision. If the route, controls or environment are unsupported, keep using the normal cloud preview.

A dependency-free instanced WebGL example lives in `scripts/cloud/instrument-fixture/`. Run `npx tsx scripts/cloud/instrument-proof.ts` to exercise the protocol. An optional checkout of the pinned shader project can be passed as the last argument.
