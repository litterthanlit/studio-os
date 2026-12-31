/** The standalone chat demo and local editor do not opt into running project code. */
export function hostedEditorEnabled() {
  return process.env.STUDIO_EDITOR_ENABLED === "1" &&
    process.env.STUDIO_CLOUD_ENABLED === "1" && process.env.STUDIO_CLOUD_RUNNER === "vercel";
}

/** The owner's link carries the values an agent suggests, so they are seen before anything runs. */
export const MAX_LINK_PROPS = 2000;
