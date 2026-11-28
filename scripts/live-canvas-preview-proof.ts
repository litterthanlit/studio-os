/**
 * Proof gate — Track A: live sandboxed preview surfaces for CodeItem & MCP.
 *
 * Verifies:
 * 1. `sanitizePreviewUrl` allows https:// and loopback http://localhost|127.0.0.1|[::1] only.
 * 2. A fixed opaque-origin sandbox applies to live URLs and inline previews.
 * 3. `rewritePreviewImports` strips `"use client"`, CSS side-effect imports, preserves
 *    pinned React 19 / Framer Motion importmap entries, and rewrites unknown packages to esm.sh.
 * 4. `buildCodePreviewSrcDoc` renders empty, html, svg, css (@keyframes), and tsx/module modes,
 *    escapes `</script>`, and injects the pause/status Preview Bridge.
 * 5. `CanvasCode.tsx` omits the editor referrer from preview requests.
 * 6. Agent ops (`add_code_item`, `patch_code`) round-trip `viewMode`, `previewUrl`, `width`, `height`,
 *    reject unsafe `previewUrl`, and update persist fingerprints cleanly.
 *
 * Run: npm run proof:live-canvas-preview
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCodePreviewSrcDoc,
  PREVIEW_IMPORT_MAP,
  PREVIEW_PAUSE_COMMAND_EVENT,
  rewritePreviewImports,
} from "../lib/canvas/code-preview-doc";
import {
  applyCanvasAgentOperations,
  buildCanvasSummary,
  getCanvasCode,
} from "../lib/agent/canvas-agent-ops";
import { hashCanvasPersistState } from "../lib/canvas/canvas-content-hash";
import {
  CODE_PREVIEW_DEFAULT_HEIGHT,
  CODE_PREVIEW_DEFAULT_WIDTH,
  createCodeItem,
  createEmptyCanvas,
  defaultCodeViewMode,
  getCodePreviewState,
  isCodeItem,
  isPreviewableCodeLanguage,
  sanitizePreviewUrl,
} from "../lib/canvas/unified-canvas-state";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function testUrlSanitization() {
  assert.equal(sanitizePreviewUrl("https://litt.md/hero"), "https://litt.md/hero");
  assert.equal(sanitizePreviewUrl("http://localhost:3000/anim"), "http://localhost:3000/anim");
  assert.equal(sanitizePreviewUrl("http://127.0.0.1:5173/demo"), "http://127.0.0.1:5173/demo");
  assert.equal(sanitizePreviewUrl("http://[::1]:4000/"), "http://[::1]:4000/");

  assert.equal(sanitizePreviewUrl("javascript:alert(1)"), undefined);
  assert.equal(sanitizePreviewUrl("data:text/html,<script>1</script>"), undefined);
  assert.equal(sanitizePreviewUrl("file:///etc/passwd"), undefined);
  assert.equal(sanitizePreviewUrl("http://example.com/evil"), undefined);
  assert.equal(sanitizePreviewUrl("http://192.168.1.5:3000"), undefined);
  assert.equal(sanitizePreviewUrl("https://user:pass@litt.md"), undefined);
  assert.equal(sanitizePreviewUrl("not a url"), undefined);

}

function testDefaultsAndModes() {
  assert.equal(defaultCodeViewMode("html"), "preview");
  assert.equal(defaultCodeViewMode("tsx"), "preview");
  assert.equal(defaultCodeViewMode("jsx"), "preview");
  assert.equal(defaultCodeViewMode("svg"), "preview");
  assert.equal(defaultCodeViewMode("typescript"), "code");
  assert.equal(defaultCodeViewMode("typescript", "http://localhost:3000"), "preview");
  assert.equal(isPreviewableCodeLanguage("css"), true);
  assert.equal(isPreviewableCodeLanguage("markdown"), false);

  const htmlCard = createCodeItem({ name: "Pulse", language: "html", content: "<div>hi</div>" });
  assert.equal(htmlCard.viewMode, "preview");
  assert.equal(htmlCard.width, CODE_PREVIEW_DEFAULT_WIDTH);
  assert.equal(htmlCard.height, CODE_PREVIEW_DEFAULT_HEIGHT);
  assert.equal(getCodePreviewState(htmlCard).mode, "preview");
  assert.deepEqual(getCodePreviewState({ ...htmlCard, viewMode: undefined }), {
    url: undefined,
    available: true,
    mode: "code",
  }, "a saved HTML card without an explicit mode remains in code view");
}

function testImportRewriter() {
  const input = [
    '"use client";',
    'import "./globals.css";',
    'import { motion } from "framer-motion";',
    'import { animate } from "motion/react";',
    'import { Sparkles } from "lucide-react";',
    'import confetti from "canvas-confetti";',
    'import * as Dialog from "@radix-ui/react-dialog";',
    'import { helper } from "./local";',
    'export { Pill } from "my-ui-lib";',
  ].join("\n");

  const out = rewritePreviewImports(input);
  assert.ok(!out.includes("use client"), "strips 'use client'");
  assert.ok(!out.includes("globals.css"), "strips side-effect CSS import");
  assert.ok(out.includes('from "framer-motion"'), "preserves importmap framer-motion");
  assert.ok(out.includes('from "motion/react"'), "preserves importmap motion/react");
  assert.ok(out.includes('from "lucide-react"'), "preserves importmap lucide-react");
  assert.ok(
    out.includes('from "https://esm.sh/canvas-confetti?external=react,react-dom"'),
    "rewrites bare npm package to esm.sh with React externals"
  );
  assert.ok(
    out.includes('from "https://esm.sh/@radix-ui/react-dialog?external=react,react-dom"'),
    "rewrites scoped package to esm.sh"
  );
  assert.ok(out.includes('from "./local"'), "leaves relative imports untouched");
  assert.ok(
    out.includes('from "https://esm.sh/my-ui-lib?external=react,react-dom"'),
    "rewrites export-from bare specifiers"
  );
}

function testSrcDocBuilder() {
  assert.equal(buildCodePreviewSrcDoc({ content: "   ", language: "html" }).kind, "empty");

  const frag = buildCodePreviewSrcDoc({
    content: "<div class='animate-pulse'>Hello</div>",
    language: "html",
    theme: "dark",
  });
  assert.equal(frag.kind, "html");
  assert.ok(frag.html.includes(PREVIEW_PAUSE_COMMAND_EVENT), "injects pause bridge");
  assert.ok(frag.html.includes("#161618"), "applies dark theme background");

  const fullDoc = buildCodePreviewSrcDoc({
    content: "<!DOCTYPE html><html><head><title>X</title></head><body>Hi</body></html>",
    language: "html",
  });
  assert.ok(fullDoc.html.includes(PREVIEW_PAUSE_COMMAND_EVENT), "injects bridge into full HTML docs");
  const implicitHead = buildCodePreviewSrcDoc({
    content: "<!-- intro --><!doctype html><html><body><header>Title</header></body></html>",
    language: "html",
  });
  assert.match(implicitHead.html, /^<!-- intro --><!doctype html><html>\s*<script>/);
  assert.match(implicitHead.html, /<header>Title<\/header>/);

  const cssDoc = buildCodePreviewSrcDoc({
    content: "@keyframes floatUp { from { opacity: 0; } to { opacity: 1; } }",
    language: "css",
  });
  assert.equal(cssDoc.kind, "css");
  assert.ok(cssDoc.html.includes("animation:floatUp"), "renders keyframe stage for @keyframes CSS");

  const svgDoc = buildCodePreviewSrcDoc({
    content: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
    language: "svg",
  });
  assert.equal(svgDoc.kind, "svg");
  assert.ok(svgDoc.html.includes(PREVIEW_PAUSE_COMMAND_EVENT));

  const tsxDoc = buildCodePreviewSrcDoc({
    content: `import { motion } from "framer-motion"; export default function Hero(){ const x = "</script>"; return <motion.div>{x}</motion.div>; }`,
    language: "tsx",
  });
  assert.equal(tsxDoc.kind, "module");
  assert.ok(tsxDoc.html.includes('<script type="importmap">'), "includes React 19 + Framer Motion importmap");
  assert.ok(tsxDoc.html.includes("sucrase"), "loads Sucrase TSX compiler");
  assert.match(PREVIEW_IMPORT_MAP["react-dom/client"], /\?external=react$/);
  assert.ok(!tsxDoc.html.includes('const x = "</script>"'), "escapes closing script tag inside serialized TSX");
  assert.ok(tsxDoc.html.includes("\\u003c/script>"), "preserves escaped script tag safely");
}

function testCanvasCodeSandboxContract() {
  const src = readFileSync(join(root, "app/canvas-v1/components/CanvasCode.tsx"), "utf8");
  const iframes = src.match(/<iframe[\s\S]*?\/>/g) ?? [];
  assert.ok(iframes.some((tag) => tag.includes("src={safeUrl}")), "found the live URL iframe");
  assert.ok(iframes.some((tag) => tag.includes("srcDoc=")), "found the inline preview iframe");
  for (const tag of iframes) {
    assert.match(tag, /sandbox="allow-scripts"/, "preview sandbox permissions stay fixed across navigation");
    assert.match(tag, /referrerPolicy="no-referrer"/, "preview requests omit the editor referrer");
  }
}

function testAgentOpsRoundTrip() {
  const added = applyCanvasAgentOperations(createEmptyCanvas(), [
    {
      type: "add_code_item",
      name: "Litt Hero",
      language: "tsx",
      content: "export default function Hero() { return <div>Litt</div>; }",
      viewMode: "preview",
      width: 720,
      height: 480,
    },
  ]);
  assert.equal(added.errors.length, 0, added.errors.join("; "));
  const item = added.state.items[0];
  assert.ok(item && isCodeItem(item));
  assert.equal(item.viewMode, "preview");
  assert.equal(item.width, 720);
  assert.equal(item.height, 480);

  const summary = buildCanvasSummary(added.state);
  assert.equal(summary.codeItems[0]?.viewMode, "preview");

  const hashA = hashCanvasPersistState(added.state);
  const patched = applyCanvasAgentOperations(added.state, [
    {
      type: "patch_code",
      itemId: item.id,
      previewUrl: "http://localhost:3000/demo",
      width: 1280,
    },
  ]);
  assert.equal(patched.errors.length, 0, patched.errors.join("; "));
  const next = getCanvasCode(patched.state, item.id)!;
  assert.equal(next.previewUrl, "http://localhost:3000/demo");
  assert.equal(next.width, 1280);
  assert.notEqual(hashCanvasPersistState(patched.state), hashA, "previewUrl/size change dirties persist hash");

  const cleared = applyCanvasAgentOperations(patched.state, [
    { type: "patch_code", itemId: item.id, previewUrl: null, viewMode: "code" },
  ]);
  assert.equal(cleared.errors.length, 0, cleared.errors.join("; "));
  assert.equal(getCanvasCode(cleared.state, item.id)?.previewUrl, undefined);
  assert.equal(getCanvasCode(cleared.state, item.id)?.viewMode, "code");

  const revived = applyCanvasAgentOperations(cleared.state, [
    { type: "patch_code", itemId: item.id, previewUrl: "https://example.com/demo" },
  ]);
  const revivedCode = getCanvasCode(revived.state, item.id)!;
  assert.equal(getCodePreviewState(revivedCode).mode, "preview");

  const badUrl = applyCanvasAgentOperations(added.state, [
    {
      type: "add_code_item",
      language: "html",
      previewUrl: "javascript:alert(1)",
    },
  ]);
  assert.equal(badUrl.applied.length, 0);
  assert.ok(badUrl.errors.some((e) => e.includes("previewUrl")));

  const invalidJsonUrl = 12 as unknown as string;
  const malformed = applyCanvasAgentOperations(added.state, [
    { type: "add_code_item", previewUrl: invalidJsonUrl },
    { type: "patch_code", itemId: item.id, previewUrl: invalidJsonUrl },
  ]);
  assert.equal(malformed.applied.length, 0);
  assert.equal(malformed.errors.length, 2);
  assert.ok(malformed.errors.every((error) => error.includes("previewUrl")));
}

function main() {
  testUrlSanitization();
  testDefaultsAndModes();
  testImportRewriter();
  testSrcDocBuilder();
  testCanvasCodeSandboxContract();
  testAgentOpsRoundTrip();
  console.log("proof:live-canvas-preview passed (6/6)");
}

main();
