/**
 * Proof gate — Production UI/UX Polish (Waves 1–4).
 *
 * Verifies:
 * 1. Zero `rounded-lg` or `rounded-xl` in audited inspector & overlay components.
 * 2. Zero `backdrop-blur` in `MasterEditOverlay.tsx`.
 * 3. Zero hardcoded light-only `bg-white` in dark-mode-ready menus/overlays.
 * 4. `app/globals.css` defines `.editor-shell :focus-visible`,
 *    `@media (prefers-reduced-motion: reduce)` for `.editor-shell`,
 *    `--artboard-shadow`, and WCAG AA (>= 5.0:1) `--text-muted` tokens.
 * 5. `LayersPanelV3.tsx` includes `role="tree"`, `role="treeitem"`, and
 *    `ArrowDown`/`ArrowUp` keyboard navigation.
 * 6. `MiniRail.tsx` implements the Zoom menu (`Zoom in`, `Zoom out`,
 *    `Zoom to 100%`, `Fit to view`).
 * 7. Production boundaries exist: `app/error.tsx`, `app/not-found.tsx`,
 *    `app/(canvas-view)/canvas/error.tsx`, `app/(canvas-view)/canvas/loading.tsx`.
 *
 * Run: npx tsx scripts/editor-polish-proof.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string): string {
  return readFileSync(join(root, relative), "utf8");
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

type CheckResult = {
  id: string;
  label: string;
  ok: boolean;
  details?: string[];
};

function findPatternMatches(relativePath: string, regex: RegExp): string[] {
  const src = read(relativePath);
  const lines = src.split(/\r?\n/);
  const hits: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (regex.test(line)) {
      hits.push(`${relativePath}:${i + 1}: ${line.trim()}`);
    }
  }
  return hits;
}

function main() {
  const results: CheckResult[] = [];

  // ── 1. Zero rounded-lg / rounded-xl in audited inspector & overlay components ──
  const radiusAuditedFiles = [
    "app/canvas-v1/components/inspector/DesignNodeInspector.tsx",
    "app/canvas-v1/components/DesignNodeContextMenu.tsx",
    "app/canvas-v1/components/ContextMenu.tsx",
    "app/canvas-v1/components/ComponentQuickPicker.tsx",
    "app/canvas-v1/components/MasterEditOverlay.tsx",
    "app/canvas-v1/components/WelcomeOverlay.tsx",
    "app/canvas-v1/components/ColorPickerPopover.tsx",
    "app/canvas-v1/components/AgentConnectPanel.tsx",
    "app/canvas-v1/components/ExportPopover.tsx",
  ];
  const radiusHits = radiusAuditedFiles.flatMap((file) =>
    findPatternMatches(file, /\brounded-(?:lg|xl)\b/),
  );
  results.push({
    id: "1-radius",
    label: "Zero rounded-lg / rounded-xl in audited inspector & overlay components",
    ok: radiusHits.length === 0,
    details: radiusHits,
  });

  // ── 2. Zero backdrop-blur in MasterEditOverlay.tsx ──
  const blurAuditedFiles = ["app/canvas-v1/components/MasterEditOverlay.tsx"];
  const blurHits = blurAuditedFiles.flatMap((file) =>
    findPatternMatches(file, /backdrop-blur|backdropFilter\s*:\s*["'][^"']*blur/i),
  );
  results.push({
    id: "2-backdrop-blur",
    label: "Zero backdrop-blur in MasterEditOverlay.tsx",
    ok: blurHits.length === 0,
    details: blurHits,
  });

  // ── 3. Zero hardcoded light-only bg-white in dark-mode-ready menus/overlays ──
  const darkReadyFiles = [
    "app/canvas-v1/components/DesignNodeContextMenu.tsx",
    "app/canvas-v1/components/ContextMenu.tsx",
    "app/canvas-v1/components/ComponentQuickPicker.tsx",
    "app/canvas-v1/components/SectionActionRail.tsx",
    "app/canvas-v1/components/WelcomeOverlay.tsx",
    "app/canvas-v1/components/CanvasCode.tsx",
    "app/canvas-v1/components/AgentConnectPanel.tsx",
    "app/canvas-v1/components/ExportPopover.tsx",
  ];
  const bgWhiteHits = darkReadyFiles.flatMap((file) =>
    findPatternMatches(file, /\bbg-white(?:\b|\/)/),
  );
  results.push({
    id: "3-dark-bg-white",
    label: "Zero hardcoded light-only bg-white in dark-mode-ready menus/overlays",
    ok: bgWhiteHits.length === 0,
    details: bgWhiteHits,
  });

  // ── 4. app/globals.css a11y, reduced motion, artboard shadow & WCAG contrast ──
  const globalsSrc = read("app/globals.css");
  const cssErrors: string[] = [];

  if (!/\.editor-shell\s+:focus-visible\s*\{/.test(globalsSrc)) {
    cssErrors.push("Missing `.editor-shell :focus-visible` rule");
  }
  if (
    !/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.editor-shell\s*\*/.test(
      globalsSrc,
    )
  ) {
    cssErrors.push("Missing `@media (prefers-reduced-motion: reduce)` rule covering `.editor-shell *`");
  }

  const darkBlockMatch = globalsSrc.match(
    /\.editor-shell,\s*\.editor-shell\[data-editor-theme="dark"\]\s*\{([\s\S]*?)\}/,
  );
  const lightBlockMatch = globalsSrc.match(
    /\.editor-shell\[data-editor-theme="light"\]\s*\{([\s\S]*?)\}/,
  );

  if (!darkBlockMatch) {
    cssErrors.push("Missing dark `.editor-shell` token block");
  } else {
    const darkBlock = darkBlockMatch[1];
    if (!/--artboard-shadow:\s*[^;]+;/.test(darkBlock)) {
      cssErrors.push("Missing `--artboard-shadow` in dark `.editor-shell`");
    }
    const darkMuted = darkBlock.match(/--text-muted:\s*(#[0-9a-fA-F]{6})\s*;/)?.[1];
    if (!darkMuted) {
      cssErrors.push("Missing `--text-muted` hex in dark `.editor-shell`");
    } else {
      const ratio = contrastRatio(darkMuted, "#111113");
      if (ratio < 5.0) {
        cssErrors.push(
          `Dark --text-muted (${darkMuted}) contrast on #111113 is ${ratio.toFixed(2)}:1 (expected >= 5.0:1)`,
        );
      }
    }
    const darkSectionLabel = darkBlock.match(/--section-label:\s*(#[0-9a-fA-F]{6})\s*;/)?.[1];
    if (!darkSectionLabel || contrastRatio(darkSectionLabel, "#111113") < 5.0) {
      cssErrors.push(`Dark --section-label (${darkSectionLabel ?? "missing"}) fails >= 5.0:1 contrast on #111113`);
    }
  }

  if (!lightBlockMatch) {
    cssErrors.push("Missing light `.editor-shell[data-editor-theme=\"light\"]` token block");
  } else {
    const lightBlock = lightBlockMatch[1];
    if (!/--artboard-shadow:\s*[^;]+;/.test(lightBlock)) {
      cssErrors.push("Missing `--artboard-shadow` in light `.editor-shell`");
    }
    const lightMuted = lightBlock.match(/--text-muted:\s*(#[0-9a-fA-F]{6})\s*;/)?.[1];
    if (!lightMuted) {
      cssErrors.push("Missing `--text-muted` hex in light `.editor-shell`");
    } else {
      const ratioOnWhite = contrastRatio(lightMuted, "#FFFFFF");
      const ratioOnSurface = contrastRatio(lightMuted, "#FAFAFA");
      if (ratioOnWhite < 5.0 || ratioOnSurface < 4.8) {
        cssErrors.push(
          `Light --text-muted (${lightMuted}) contrast is ${ratioOnWhite.toFixed(2)}:1 on #FFFFFF / ${ratioOnSurface.toFixed(2)}:1 on #FAFAFA`,
        );
      }
    }
    const lightSectionLabel = lightBlock.match(/--section-label:\s*(#[0-9a-fA-F]{6})\s*;/)?.[1];
    if (!lightSectionLabel || contrastRatio(lightSectionLabel, "#FFFFFF") < 5.0) {
      cssErrors.push(`Light --section-label (${lightSectionLabel ?? "missing"}) fails >= 5.0:1 contrast on #FFFFFF`);
    }
  }

  results.push({
    id: "4-globals-css",
    label: "app/globals.css defines focus-visible, reduced-motion, --artboard-shadow & WCAG --text-muted",
    ok: cssErrors.length === 0,
    details: cssErrors,
  });

  // ── 5. LayersPanelV3.tsx keyboard-accessible tree ──
  const layersSrc = read("app/canvas-v1/components/LayersPanelV3.tsx");
  const layersErrors: string[] = [];
  if (!/role="tree"/.test(layersSrc)) layersErrors.push('Missing `role="tree"`');
  if (!/aria-label="Canvas layers"/.test(layersSrc)) {
    layersErrors.push('Missing `aria-label="Canvas layers"`');
  }
  if (!/role="treeitem"/.test(layersSrc)) layersErrors.push('Missing `role="treeitem"`');
  if (!/aria-selected=/.test(layersSrc)) layersErrors.push("Missing `aria-selected` on tree items");
  if (!/ArrowDown/.test(layersSrc)) layersErrors.push("Missing `ArrowDown` keyboard handler");
  if (!/ArrowUp/.test(layersSrc)) layersErrors.push("Missing `ArrowUp` keyboard handler");
  if (!/ArrowRight/.test(layersSrc) || !/ArrowLeft/.test(layersSrc)) {
    layersErrors.push("Missing `ArrowLeft`/`ArrowRight` expand/collapse keyboard handler");
  }
  if (!/Home/.test(layersSrc) || !/End/.test(layersSrc)) {
    layersErrors.push("Missing `Home`/`End` keyboard handler");
  }
  results.push({
    id: "5-layers-tree-a11y",
    label: "LayersPanelV3.tsx implements ARIA tree/treeitem roles and keyboard navigation",
    ok: layersErrors.length === 0,
    details: layersErrors,
  });

  // ── 6. MiniRail.tsx Figma-style Zoom popover menu ──
  const miniRailSrc = read("app/canvas-v1/components/MiniRail.tsx");
  const zoomErrors: string[] = [];
  if (!/aria-haspopup="menu"/.test(miniRailSrc)) {
    zoomErrors.push('Missing `aria-haspopup="menu"` on zoom trigger');
  }
  if (!/aria-expanded=/.test(miniRailSrc)) {
    zoomErrors.push("Missing `aria-expanded` on zoom trigger");
  }
  for (const label of ["Zoom in", "Zoom out", "Zoom to 50%", "Zoom to 100%", "Zoom to 200%", "Fit to view"]) {
    if (!miniRailSrc.includes(label)) {
      zoomErrors.push(`Missing zoom menu item "${label}"`);
    }
  }
  results.push({
    id: "6-minirail-zoom-menu",
    label: "MiniRail.tsx implements accessible Figma-style Zoom popover menu",
    ok: zoomErrors.length === 0,
    details: zoomErrors,
  });

  // ── 7. Production Next.js boundaries exist ──
  const boundaryFiles = [
    "app/error.tsx",
    "app/not-found.tsx",
    "app/(canvas-view)/canvas/error.tsx",
    "app/(canvas-view)/canvas/loading.tsx",
  ];
  const boundaryErrors: string[] = [];
  for (const file of boundaryFiles) {
    if (!existsSync(join(root, file))) {
      boundaryErrors.push(`Missing boundary file: ${file}`);
    } else {
      const src = read(file);
      if (file.endsWith("error.tsx") && !src.includes('"use client"')) {
        boundaryErrors.push(`${file} must include "use client" directive`);
      }
      if (file.endsWith("error.tsx") && /error\.stack/.test(src)) {
        boundaryErrors.push(`${file} must not leak error.stack`);
      }
    }
  }
  results.push({
    id: "7-nextjs-boundaries",
    label: "Production Next.js error, not-found, and canvas loading/error boundaries exist",
    ok: boundaryErrors.length === 0,
    details: boundaryErrors,
  });

  // ── Report ──
  let failed = 0;
  for (const r of results) {
    const prefix = r.ok ? "PASS" : "FAIL";
    console.log(`[${prefix}] ${r.id}: ${r.label}`);
    if (!r.ok && r.details?.length) {
      failed += 1;
      for (const detail of r.details.slice(0, 12)) {
        console.log(`       - ${detail}`);
      }
      if (r.details.length > 12) {
        console.log(`       ... and ${r.details.length - 12} more`);
      }
    }
  }

  if (failed > 0) {
    console.error(`[proof:editor-polish] FAILED (${failed}/${results.length} checks failed)`);
    process.exit(1);
  }

  console.log(`[proof:editor-polish] ok (${results.length}/${results.length} checks passed)`);
}

main();
