# Harness fix 2: never ship missing media

Benchmark v2 (2026-11-06): CR-1's harnessed page showed a broken image with its alt text ("Feature 1 Image"), and export preflight kept reporting "missing image sources". The resolver deleted every `photo:` intent it could not resolve, so image nodes rendered nothing and frames lost their cover photo while keeping the white text meant for it: white on white.

## What changed

`resolveDesignMediaUrls` (every generation path calls it: screens, variants, screen sets, section regeneration, the visual-refine loop) now guarantees each image renders:

1. `photo:` intents resolve through Lummi as before.
2. **Model-written URLs are probed** (HEAD, then a 1 KB GET when HEAD is refused; 3 s timeout). Lummi and Convex storage hosts are trusted without a probe. A URL that does not serve an image, and any relative or non-URL src (`/images/x.png`, `hero.jpg`), is searched again from the node's alt text or name.
3. **Anything still unresolved gets a deliberate fallback** (`lib/canvas/media-fallback.ts`):
   - image nodes: a tinted SVG surface as a `data:` URI (renders on the canvas and in exports), alt text kept;
   - cover images: a two-stop gradient picked against the text on the frame (dark when the text is light, light otherwise), tinted by the design's accent (first solid button), scrim off; text that still misses 4.5:1 on either stop is nudged in lightness only.

Without `LUMMI_API_KEY` every photo intent takes the fallback instead of disappearing.

## Proof

`npm run proof:media-fallback`: without a key, four broken or unresolved images get fallback surfaces, a serving URL is kept, white hero text lands on a dark gradient and dark quote text on a light one (all ≥ 4.5:1 on both stops), and the HTML export has no empty, relative or `photo:` sources. With a stubbed key, intents resolve and the 404 and relative sources are searched again from their alt text; stock URLs are not probed.
