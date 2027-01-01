import { Sandbox } from "@vercel/sandbox";
import { CloudError } from "../edits";
import { seekableInstrument } from "../instrument";
import type { CloudRunner } from "../types";
import { privatePool } from "./lease";
import { runIsolated, type AdaptiveBuild, type LayoutRequest } from "./sandbox";
import type { LiveSurface } from "../live";
import { attachArtwork, playInSandbox } from "./play";

export type { LaunchPlan } from "./plan";
export { preparePlan } from "./preview";

export function sandboxRunner(owner: string, secret: string, receive?: (surface: LiveSurface) => void): CloudRunner {
  const enabled = process.env.STUDIO_CLOUD_RUNNER === "vercel";
  const pool = enabled && process.env.STUDIO_CLOUD_WARM !== "0"
    ? privatePool(owner, secret, options => Sandbox.get(options))
    : undefined;
  return {
    async adaptive(input, paths, recipe) {
      if (!enabled) throw new CloudError("Private preview is not configured for this environment.", 503);
      let build: AdaptiveBuild | undefined;
      // The application bundle must be built from pristine source in a fresh VM.
      // The regular warm runner may already have another direction applied.
      await runIsolated(input, options => Sandbox.create(options), undefined, undefined, {
        paths,
        ...(recipe ? { recipe: { sheet: recipe.sheet, cells: recipe.cells } } : {}),
        receive: result => { build = result; },
      });
      if (!build) throw new CloudError("The app did not return playable controls.", 422);
      return build;
    },
    ...(receive && enabled ? {
      attachArtwork: (input, frame) => attachArtwork(input, frame, receive),
    } : {}),
    ...(pool ? {
      canReuse: (ticket: string, scope: string) => Boolean(pool.valid(ticket, scope)),
      release: pool.release,
    } : {}),
    supportsRuntime(input) {
      return !input.pressSelector && input.runtime?.seed === undefined && seekableInstrument(input);
    },
    async render(input, edit) {
      if (!enabled) throw new CloudError("Private preview is not configured for this environment.", 503);
      const render = (layout?: LayoutRequest) => runIsolated(input, options => Sandbox.create(options),
        pool && edit ? { pool, edit } : undefined, layout);
      return receive ? playInSandbox(input, render, receive) : render();
    },
  };
}
