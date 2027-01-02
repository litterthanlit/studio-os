// The frame is as tall as what the app draws. Anything that counts its height from that frame stretches it, and then
// stretches with it. So heights count from the window of a laptop instead, or of a phone.

export const windowHeight = (width: number) => (width <= 500 ? 844 : 900);
/** For the page's own styles, beside the ones `windowed` has been over. */
export const PHONE = "@media (max-width: 500px) { :root { --studio-vh: 8.44px; } }";

/** The same styles, with every height that counts from a window counting from that one. */
export function windowed(css: string) {
  if (!css.includes("vh")) return css;
  const parts = css.split(/([{};])/);
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i + 1] === "{" || !parts[i].includes("vh") || parts[i].startsWith("base64,")) continue;
    parts[i] = parts[i].replace(/(?<![\w.#/+-])(-?(?:\d+\.?\d*|\.\d+))[sld]?vh\b/g, "calc(var(--studio-vh, 9px) * $1)");
  }
  return parts.join("");
}
