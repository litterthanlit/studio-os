import { z } from "zod";
import type { BuiltComponent } from "./build";

const scalar = z.union([z.number(), z.boolean(), z.string().max(8000)]);
export const contextValues = z.record(
  z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  z.string().regex(/^[a-zA-Z0-9_.-]{1,120}$/),
);
const initialState = z.object({
  context: contextValues.optional(),
  initialProps: z
    .record(
      z
        .string()
        .regex(/^[a-zA-Z][\w-]{0,80}$/)
        .refine(
          (key) =>
            ![
              "dangerouslySetInnerHTML",
              "constructor",
              "ref",
              "prototype",
            ].includes(key),
        ),
      scalar,
    )
    .optional(),
  initialCssVars: z
    .record(z.string().regex(/^--[\w-]{1,120}$/), z.string().max(2048))
    .optional(),
  childrenText: z.string().max(8000).optional(),
  initialReducedMotion: z.boolean().optional(),
});

// The stored bundle is untrusted. Enforce the network restrictions before
// any VM markup and use only in a sandboxed, opaque-origin srcdoc.
const start = '<!doctype html>\n<html lang="en" >\n  <head>';
const slot =
  '<script type="application/json" id="studio-preview-state">{}</script>';
const policy =
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'\">";

export function renderPreparedDocument(
  build: BuiltComponent,
  request: unknown,
): string | null {
  const state = initialState.safeParse(request);
  if (
    !state.success ||
    !build.html.startsWith(start) ||
    !build.html.includes(slot)
  )
    return null;
  const json = JSON.stringify(state.data).replace(/</g, "\\u003c");
  if (Buffer.byteLength(json) > 64 * 1024) return null;
  const attrs = Object.entries(state.data.context ?? {})
    .map(([k, v]) => "data-" + k + '="' + v + '"')
    .join(" ");
  const prefix =
    '<!doctype html>\n<html lang="en" ' + attrs + ">\n  <head>" + policy;
  return (
    prefix +
    build.html
      .slice(start.length)
      .replace(
        slot,
        () =>
          '<script type="application/json" id="studio-preview-state">' +
          json +
          "</script>",
      )
  );
}

export function previewMetadata(build: BuiltComponent) {
  return {
    lockSha256: build.lockSha256,
    ...(build.approximateTheme
      ? { approximateTheme: build.approximateTheme }
      : {}),
  };
}
