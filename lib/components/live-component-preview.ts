// lib/components/live-component-preview.ts
// Isolated server-side live component preview bundler.
// Compiles ANY real React repository component (buttons, badges, segmented controls, cards, etc.)
// with its actual CSS stylesheets via Tailwind v4 (@tailwindcss/postcss) + esbuild into a
// self-contained preview document supporting instant live CSS-var, prop, and reduced-motion updates.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import type {
  BindingScalarValue,
  RepoFileEntry,
} from "./live-component-types";

export type LiveComponentPreviewRequest = {
  files: readonly RepoFileEntry[];
  modulePath: string;
  exportName: string;
  initialProps?: Record<string, BindingScalarValue>;
  context?: Record<string, string>;
  stylePaths?: string[];
  childrenText?: string;
};

export type LiveComponentPreviewResult =
  | {
      ok: true;
      html: string;
      compiledBytes: number;
      mountedExport: string;
      mountedModule: string;
    }
  | {
      ok: false;
      error: string;
    };

function normalizeRel(p: string): string {
  const clean = p.replace(/\\/g, "/").replace(/^\/+/, "");
  if (clean.includes("..")) {
    throw new Error(`Unsafe file path in preview bundle: ${p}`);
  }
  return clean;
}

/**
 * Builds an isolated, self-contained HTML document mounting the ACTUAL React component
 * (`exportName` from `modulePath`) with its real CSS and Tailwind v4 rules.
 *
 * Supports live `postMessage` updates from the parent Studio inspector:
 * `{ type: "STUDIO_LIVE_PREVIEW_UPDATE", cssVars, props, reducedMotion }`
 */
export async function buildLiveComponentPreviewDocument(
  req: LiveComponentPreviewRequest,
): Promise<LiveComponentPreviewResult> {
  const workDir = mkdtempSync(path.join(tmpdir(), "studio-live-preview-"));
  const repoRoot = process.cwd();
  try {
    const normModule = normalizeRel(req.modulePath);
    const writtenCssPaths: string[] = [];

    for (const file of req.files) {
      const rel = normalizeRel(file.path);
      const dest = path.join(workDir, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, file.content, "utf8");
      if (rel.endsWith(".css")) {
        writtenCssPaths.push(rel);
      }
    }

    const cssToInclude =
      req.stylePaths && req.stylePaths.length > 0
        ? req.stylePaths.map(normalizeRel).filter((p) => writtenCssPaths.includes(p))
        : writtenCssPaths;

    const rawCssChunks = cssToInclude.map((p) => {
      const found = req.files.find((f) => normalizeRel(f.path) === p);
      return found ? `/* ${p} */\n${found.content}` : "";
    });

    const contextAttrs = Object.entries(req.context ?? {})
      .map(([k, v]) => `data-${k.replace(/[^a-zA-Z0-9_-]/g, "")}=${JSON.stringify(v)}`)
      .join(" ");

    const mountEntryPath = path.join(workDir, "__studio_preview_entry.tsx");
    const relImport = `./${normModule.replace(/\.(?:tsx|ts|jsx|js)$/, "")}`;

    const mountSource = `
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as TargetMod from ${JSON.stringify(relImport)};

const TargetComponent = (TargetMod as Record<string, any>)[${JSON.stringify(req.exportName)}] || (TargetMod as any).default;
const INITIAL_PROPS = ${JSON.stringify(req.initialProps ?? {})};
const DEFAULT_CHILDREN = ${JSON.stringify(req.childrenText ?? req.exportName)};

function PreviewHost() {
  const [liveProps, setLiveProps] = useState<Record<string, any>>(INITIAL_PROPS);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object" || msg.type !== "STUDIO_LIVE_PREVIEW_UPDATE") return;
      if (msg.cssVars && typeof msg.cssVars === "object") {
        for (const [k, v] of Object.entries(msg.cssVars)) {
          if (typeof k === "string" && k.startsWith("--") && typeof v === "string") {
            document.documentElement.style.setProperty(k, v);
          }
        }
      }
      if (msg.props && typeof msg.props === "object") {
        setLiveProps((prev) => ({ ...prev, ...msg.props }));
      }
      if (typeof msg.reducedMotion === "boolean") {
        setReducedMotion(msg.reducedMotion);
        document.documentElement.dataset.studioReducedMotion = msg.reducedMotion ? "true" : "false";
      }
    };
    window.addEventListener("message", onMessage);
    window.parent?.postMessage({ type: "STUDIO_LIVE_PREVIEW_READY", exportName: ${JSON.stringify(req.exportName)} }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, []);

  if (!TargetComponent) {
    return <div data-studio-preview-error="true">Export ${req.exportName} not found in ${normModule}</div>;
  }

  return (
    <div
      data-studio-live-mount="true"
      data-studio-reduced-motion={reducedMotion ? "true" : "false"}
      ${contextAttrs}
      style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, boxSizing: "border-box" }}
    >
      <TargetComponent {...liveProps}>{liveProps.children ?? DEFAULT_CHILDREN}</TargetComponent>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<PreviewHost />);
`;
    writeFileSync(mountEntryPath, mountSource, "utf8");

    const entryCss = [
      `@import "${path.join(repoRoot, "node_modules/tailwindcss/index.css")}";`,
      `@source ".";`,
      `@custom-variant data-loading (&[data-loading]);`,
      ...rawCssChunks,
      `html[data-studio-reduced-motion="true"] * { transition-duration: 0ms !important; animation-duration: 0ms !important; }`,
      `html[data-studio-reduced-motion="true"] { --press-scale: 1 !important; --press-depth: 0px !important; }`,
    ].join("\n");

    const cssEntryPath = path.join(workDir, "__studio_preview.css");
    writeFileSync(cssEntryPath, entryCss, "utf8");

    const cssResult = await postcss([tailwindcss({ base: workDir })]).process(entryCss, {
      from: cssEntryPath,
    });

    const jsBuild = await esbuild.build({
      entryPoints: [mountEntryPath],
      bundle: true,
      write: false,
      format: "iife",
      jsx: "automatic",
      nodePaths: [path.join(repoRoot, "node_modules")],
      define: {
        "process.env.NODE_ENV": '"production"',
      },
      loader: {
        ".tsx": "tsx",
        ".ts": "ts",
        ".jsx": "jsx",
        ".js": "js",
      },
    });

    const jsBundle = jsBuild.outputFiles[0]?.text ?? "";
    const html = `<!doctype html>
<html lang="en" ${contextAttrs}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <style>${cssResult.css}</style>
  </head>
  <body style="margin:0;background:transparent;">
    <div id="root"></div>
    <script>${jsBundle}</script>
  </body>
</html>`;

    return {
      ok: true,
      html,
      compiledBytes: Buffer.byteLength(html, "utf8"),
      mountedExport: req.exportName,
      mountedModule: normModule,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to build live component preview",
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
