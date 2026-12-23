import { Sandbox } from "@vercel/sandbox";
import { CloudError } from "../edits";
import type { CloudRunner } from "../types";
import { privatePool } from "./lease";
import { runIsolated } from "./sandbox";

export { preparePlan, type LaunchPlan } from "./plan";

export function sandboxRunner(owner: string, secret: string): CloudRunner {
  const enabled = process.env.STUDIO_CLOUD_RUNNER === "vercel";
  const pool = enabled && process.env.STUDIO_CLOUD_WARM !== "0"
    ? privatePool(owner, secret, options => Sandbox.get(options))
    : undefined;
  return {
    ...(pool ? {
      canReuse: (ticket: string, scope: string) => Boolean(pool.valid(ticket, scope)),
      release: pool.release,
    } : {}),
    async render(input, edit) {
      if (!enabled) throw new CloudError("Private preview is not configured for this environment.", 503);
      return runIsolated(input, options => Sandbox.create(options), pool && edit ? { pool, edit } : undefined);
    },
  };
}
