/** The standalone chat demo and local editor do not opt into running project code. */
export function hostedEditorEnabled() {
  return process.env.STUDIO_EDITOR_ENABLED === "1" &&
    process.env.STUDIO_CLOUD_ENABLED === "1" && process.env.STUDIO_CLOUD_RUNNER === "vercel";
}
