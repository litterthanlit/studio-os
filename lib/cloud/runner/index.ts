import { Sandbox } from "@vercel/sandbox";
import { CloudError } from "../edits";
import type { CloudRunner } from "../types";
import { runIsolated } from "./sandbox";

export { preparePlan, type LaunchPlan } from "./plan";

export const sandboxRunner: CloudRunner = {
  async render(input) {
    if (process.env.STUDIO_CLOUD_RUNNER !== "vercel") {
      throw new CloudError("Private preview is not configured for this environment.", 503);
    }
    return runIsolated(input, (options) => Sandbox.create(options));
  },
};
