import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import * as esbuild from "esbuild";
import { chromium, webkit, type BrowserType, type Page } from "playwright";
import {
  BRIDGE_HANDSHAKE_TYPE,
  PREVIEW_BRIDGE_PROTOCOL_VERSION,
  buildSandboxBridgeScript,
  buildScopedEditCss,
  createSourceManifest,
  describeSourceEdit,
  instrumentJsxSource,
  isBridgeHandshakeEvent,
  mapIframeRectToHost,
  parseSandboxMessage,
  resolveSelectionToSource,
  type BridgeRect,
  type ResolvedSelection,
  type SelectionPayload,
  type SourceEdit,
  type SourceManifest,
} from "../../lib/preview-bridge";

const REPO_ROOT = path.resolve(__dirname, "../..");

function resolveBrowserExecutable(
  kind: "chromium" | "webkit",
): string | undefined {
  const defaultPath =
    kind === "chromium" ? chromium.executablePath() : webkit.executablePath();
  if (defaultPath && fs.existsSync(defaultPath)) return defaultPath;

  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/ms-playwright";
  if (fs.existsSync(root)) {
    const entries = fs
      .readdirSync(root)
      .filter((name) =>
        kind === "chromium"
          ? name.startsWith("chromium-")
          : name.startsWith("webkit-"),
      )
      .sort()
      .reverse();

    for (const dir of entries) {
      const candidates =
        kind === "chromium"
          ? [
              path.join(root, dir, "chrome-linux64", "chrome"),
              path.join(root, dir, "chrome-linux", "chrome"),
            ]
          : [path.join(root, dir, "pw_run.sh")];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }

  if (kind === "chromium") {
    for (const sys of ["/usr/bin/chromium", "/usr/bin/google-chrome"]) {
      if (fs.existsSync(sys)) return sys;
    }
  }
  return undefined;
}

function makeBaseSelection(
  overrides: Partial<SelectionPayload> = {},
): SelectionPayload {
  return {
    targetRect: { x: 10, y: 20, width: 200, height: 48 },
    twinRects: [{ x: 10, y: 20, width: 200, height: 48 }],
    rawSourceAttr: null,
    sourceAttr: null,
    instanceKey: null,
    duplicateKeyCount: 0,
    twinCount: 1,
    inShadowDom: false,
    hasUnmappedInnerHtml: false,
    decorativeTarget: false,
    tag: "div",
    computedSnapshot: {
      padding: "12px",
      radius: "8px",
      backgroundColor: "rgb(255, 255, 255)",
      color: "rgb(24, 24, 27)",
      fontSize: "14px",
      fontWeight: "500",
      height: "48px",
    },
    ancestors: [],
    ...overrides,
  };
}

function runUnitAndAstChecks(): void {
  // 1. Protocol validator: prototype pollution, non-finite coords, invalid versions.
  const polluted = JSON.parse(
    '{"type":"mode-ack","mode":"edit","theme":"light","__proto__":{"polluted":true}}',
  );
  assert.equal(parseSandboxMessage(polluted), null);
  assert.equal(
    parseSandboxMessage({
      type: "bridge-ready",
      protocolVersion: 999,
      origin: "null",
      mode: "interact",
      theme: "light",
    }),
    null,
  );
  assert.equal(
    parseSandboxMessage({
      type: "scroll-or-resize",
      targetRect: { x: Number.NaN, y: 0, width: 10, height: 10 },
      twinRects: [],
    }),
    null,
  );
  assert.equal(
    parseSandboxMessage({
      type: "scroll-or-resize",
      targetRect: { x: 0, y: 0, width: -1, height: 10 },
      twinRects: [],
    }),
    null,
  );
  assert.deepEqual(
    parseSandboxMessage({
      type: "bridge-ready",
      protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
      origin: "null",
      mode: "interact",
      theme: "dark",
    }),
    {
      type: "bridge-ready",
      protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
      origin: "null",
      mode: "interact",
      theme: "dark",
    },
  );

  // Handshake verifier rejects wrong origin, wrong source, or missing port.
  const fakeWindow = {} as Window;
  const fakePort = {} as MessagePort;
  assert.equal(
    isBridgeHandshakeEvent(
      {
        source: fakeWindow,
        origin: "null",
        ports: [fakePort],
        data: {
          type: BRIDGE_HANDSHAKE_TYPE,
          protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
        },
      } as unknown as MessageEvent,
      fakeWindow,
    ),
    true,
  );
  assert.equal(
    isBridgeHandshakeEvent(
      {
        source: fakeWindow,
        origin: "https://example.com",
        ports: [fakePort],
        data: {
          type: BRIDGE_HANDSHAKE_TYPE,
          protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
        },
      } as unknown as MessageEvent,
      fakeWindow,
    ),
    false,
  );
  assert.equal(
    isBridgeHandshakeEvent(
      {
        source: {} as Window,
        origin: "null",
        ports: [fakePort],
        data: {
          type: BRIDGE_HANDSHAKE_TYPE,
          protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
        },
      } as unknown as MessageEvent,
      fakeWindow,
    ),
    false,
  );

  // 2. mapIframeRectToHost math (360/390 = 0.9230769... scaled phone frame) + clamping.
  const scale = 360 / 390;
  const mapped = mapIframeRectToHost(
    { x: 24, y: 112, width: 342, height: 52 },
    { x: 15, y: 48 },
    scale,
  );
  assert.ok(Math.abs(mapped.x - (15 + 24 * scale)) <= 0.5);
  assert.ok(Math.abs(mapped.y - (48 + 112 * scale)) <= 0.5);
  assert.ok(Math.abs(mapped.width - 342 * scale) <= 0.5);
  assert.ok(Math.abs(mapped.height - 52 * scale) <= 0.5);

  const clampedZero = mapIframeRectToHost(
    { x: 10, y: 10, width: 100, height: 40 },
    { x: 0, y: 0 },
    0,
  );
  assert.ok(clampedZero.width > 0 && clampedZero.height > 0);
  const clampedNeg = mapIframeRectToHost(
    { x: 10, y: 10, width: 100, height: 40 },
    { x: 0, y: 0 },
    -5,
  );
  assert.ok(clampedNeg.width > 0 && clampedNeg.height > 0);
  const clampedNan = mapIframeRectToHost(
    { x: 10, y: 10, width: 100, height: 40 },
    { x: 0, y: 0 },
    Number.NaN,
  );
  assert.equal(clampedNan.width, 100);

  // 3. instrumentJsxSource AST checks.
  const sampleTsx = [
    'import React, { Fragment } from "react";',
    "export function TransferList({ items, badges, rawNote }: any) {",
    "  return (",
    "    <section>",
    "      <CustomHeader title=\"Send\" />",
    "      <button type=\"button\">Send now</button>",
    "      <ul>",
    "        {items.map((item: any, idx: number) => (",
    "          <li key={item.id} className=\"row\">",
    "            <div className=\"avatar\">{item.initials}</div>",
    "            {item.tags.map((tag: string, tIdx: number) => (",
    "              <span key={tIdx} className=\"inner-tag\">{tag}</span>",
    "            ))}",
    "          </li>",
    "        ))}",
    "      </ul>",
    "      <div>",
    "        {badges.map((b: string, i: number) => (",
    "          <span key={i} className=\"idx-badge\">{b}</span>",
    "        ))}",
    "        {badges.map((b: string) => (",
    "          <span key={Math.random()} className=\"rnd-badge\">{b}</span>",
    "        ))}",
    "        {badges.map((b: string, i: number) => (",
    "          <span key={`b-${i}`} className=\"tpl-idx-badge\">{b}</span>",
    "        ))}",
    "        {items.map((item: any) => (",
    "          <Fragment key={`frag-${item.id}`}>",
    "            <p className=\"frag-child\">{item.name}</p>",
    "          </Fragment>",
    "        ))}",
    "        {badges.map((b: string) => (",
    "          <React.Fragment key={Date.now()}>",
    "            <em className=\"date-child\">{b}</em>",
    "          </React.Fragment>",
    "        ))}",
    "      </div>",
    "      <>",
    "        <footer className=\"foot\">Done</footer>",
    "      </>",
    "      <div className=\"raw\" dangerouslySetInnerHTML={{ __html: rawNote }} />",
    "    </section>",
    "  );",
    "}",
  ].join("\n");

  const astResult = instrumentJsxSource("src/TransferList.tsx", sampleTsx);
  assert.equal(astResult.skipped, undefined);
  // Line count preserved 1:1.
  assert.equal(
    astResult.code.split("\n").length,
    sampleTsx.split("\n").length,
    "instrumentJsxSource must preserve exact line count",
  );
  // Custom PascalCase components and Fragment are NOT instrumented.
  assert.ok(!astResult.code.includes("<CustomHeader data-studio-source"));
  assert.ok(!astResult.code.includes("<Fragment data-studio-source"));
  assert.ok(!astResult.code.includes("<React.Fragment data-studio-source"));

  // Check manifest entries & labels.
  const liEntry = astResult.manifest.find((e) => e.label === "TransferList · li");
  assert.ok(liEntry, "expected TransferList · li in manifest");
  assert.equal(liEntry.line, 9);
  assert.equal(liEntry.kind, "repeated");
  assert.equal(liEntry.componentName, "TransferList");

  // Stable key on <li> AND propagated to child <div className="avatar"> with runtime undefined/null/NaN guard.
  assert.match(
    astResult.code,
    /<li data-studio-source="src\/TransferList\.tsx:9:\d+" data-studio-key=\{\(\(__k\) => \(\(typeof __k === "string" && __k\.length > 0\) \|\| \(typeof __k === "number" && Number\.isFinite\(__k\)\) \? String\(__k\) : undefined\)\)\(item\.id\)\}/,
  );
  assert.match(
    astResult.code,
    /<div data-studio-source="src\/TransferList\.tsx:10:\d+" data-studio-key=\{\(\(__k\) => \(\(typeof __k === "string" && __k\.length > 0\) \|\| \(typeof __k === "number" && Number\.isFinite\(__k\)\) \? String\(__k\) : undefined\)\)\(item\.id\)\} className="avatar"/,
  );
  // Nested inner .map() with index key must NOT inherit outer item.id!
  assert.match(
    astResult.code,
    /<span data-studio-source="src\/TransferList\.tsx:12:\d+" key=\{tIdx\} className="inner-tag"/,
  );
  assert.ok(
    !astResult.code.includes('className="inner-tag"').valueOf() ||
      !/<span[^>]*data-studio-key[^>]*className="inner-tag"/.test(astResult.code),
  );
  // Index key, Math.random() key, template-with-index key, Date.now() key -> NO data-studio-key!
  assert.doesNotMatch(
    astResult.code,
    /<span[^>]*data-studio-key[^>]*className="idx-badge"/,
  );
  assert.doesNotMatch(
    astResult.code,
    /<span[^>]*data-studio-key[^>]*className="rnd-badge"/,
  );
  assert.doesNotMatch(
    astResult.code,
    /<span[^>]*data-studio-key[^>]*className="tpl-idx-badge"/,
  );
  assert.doesNotMatch(
    astResult.code,
    /<em[^>]*data-studio-key[^>]*className="date-child"/,
  );
  // Stable template key on <Fragment> propagates to <p className="frag-child">.
  assert.match(
    astResult.code,
    /<p data-studio-source="src\/TransferList\.tsx:29:\d+" data-studio-key=\{\(\(__k\) => \(\(typeof __k === "string" && __k\.length > 0\) \|\| \(typeof __k === "number" && Number\.isFinite\(__k\)\) \? String\(__k\) : undefined\)\)\(`frag-\$\{item\.id\}`\)\} className="frag-child"/,
  );
  // dangerouslySetInnerHTML emits data-studio-dynamic-html="true" and is excluded from manifest.
  assert.match(
    astResult.code,
    /<div data-studio-dynamic-html="true" className="raw" dangerouslySetInnerHTML/,
  );
  assert.equal(
    astResult.manifest.some((e) => e.line === 41),
    false,
    "dangerouslySetInnerHTML element must not be in manifest",
  );

  // 3b. Hardening AST regression tests:
  // - multiline // comment in key expression (stripped cleanly, valid TSX, 1:1 line count)
  // - unstable local alias (`const k = idx`, `let m = item.id`) rejected
  // - nested non-map render-prop callback does NOT inherit outer key
  // - typeArguments offset does not corrupt TSX syntax
  const edgeTsx = [
    'import React from "react";',
    "export function EdgeCases({ items, Box }: any) {",
    "  return (",
    "    <div>",
    "      {items.map((item: any, idx: number) => {",
    "        const aliasIdx = idx;",
    "        let mutableKey = item.id;",
    "        return (",
    "          <section key={",
    "            // stable id comment",
    "            item.id // trailing line comment",
    "          }>",
    "            <div key={aliasIdx} className=\"alias-idx\" />",
    "            <div key={mutableKey} className=\"mutable-key\" />",
    "            <Box<string> renderContent={(item: any) => <span className=\"render-prop-child\">{item.label}</span>} />",
    "            <p className=\"direct-child\">{item.name}</p>",
    "          </section>",
    "        );",
    "      })}",
    "      <div<string> className=\"generic-intrinsic\" />",
    "    </div>",
    "  );",
    "}",
  ].join("\n");
  const edgeRes = instrumentJsxSource("src/EdgeCases.tsx", edgeTsx);
  assert.equal(edgeRes.skipped, undefined);
  assert.equal(
    edgeRes.code.split("\n").length,
    edgeTsx.split("\n").length,
    "edge cases must preserve exact 1:1 line count",
  );
  // Verify instrumented output parses cleanly as TSX (no corrupted // comment or broken <T>!).
  const edgeParse = esbuild.transformSync(edgeRes.code, {
    loader: "tsx",
    sourcefile: "src/EdgeCases.tsx",
  });
  assert.ok(edgeParse.code.length > 0);
  // Commented key printed cleanly without // comment and propagated to direct child <p>.
  assert.match(edgeRes.code, /<section data-studio-source="src\/EdgeCases\.tsx:9:\d+" data-studio-key=\{[^}]+\(item\.id\)\}/);
  assert.match(edgeRes.code, /<p data-studio-source="src\/EdgeCases\.tsx:16:\d+" data-studio-key=\{[^}]+\(item\.id\)\} className="direct-child"/);
  // Unstable local aliases (`const aliasIdx = idx`, `let mutableKey = item.id`) -> NO data-studio-key!
  assert.doesNotMatch(edgeRes.code, /<div[^>]*data-studio-key[^>]*className="alias-idx"/);
  assert.doesNotMatch(edgeRes.code, /<div[^>]*data-studio-key[^>]*className="mutable-key"/);
  // Nested render-prop callback child must NOT inherit outer key!
  assert.doesNotMatch(edgeRes.code, /<span[^>]*data-studio-key[^>]*className="render-prop-child"/);
  // Generic intrinsic `typeArguments` attribute inserted AFTER `<string>`, not between `div` and `<string>`.
  assert.match(edgeRes.code, /<div<string> data-studio-source="src\/EdgeCases\.tsx:20:\d+" className="generic-intrinsic"/);

  // Fail-closed path validation.
  for (const badPath of [
    "",
    "../secrets.tsx",
    "src/../../etc/passwd.tsx",
    "/abs/path/App.tsx",
    "C:\\Users\\demo\\App.tsx",
  ]) {
    const res = instrumentJsxSource(badPath, "<div />");
    assert.equal(res.skipped, "invalid-path");
    assert.equal(res.code, "<div />");
    assert.equal(res.manifest.length, 0);
  }
  const nmRes = instrumentJsxSource(
    "node_modules/ui-kit/Button.tsx",
    "<button />",
  );
  assert.equal(nmRes.skipped, "node-modules");
  assert.equal(nmRes.code, "<button />");
  assert.equal(nmRes.manifest.length, 0);

  // 4. Fail-closed resolver & CSS injection & custom attribute names checks.
  const manifest = createSourceManifest(astResult.manifest);
  const buttonEntry = astResult.manifest.find(
    (e) => e.label === "TransferList · button",
  )!;
  assert.ok(buttonEntry);

  // Descendant inside dangerouslySetInnerHTML carrying a VALID manifest data-studio-source MUST stay dynamic-html read-only!
  const spoofedInDynamic = resolveSelectionToSource(
    makeBaseSelection({
      tag: "span",
      rawSourceAttr: buttonEntry.sourceId,
      sourceAttr: buttonEntry.sourceId,
      hasUnmappedInnerHtml: false,
      ancestors: [
        {
          tag: "div",
          sourceAttr: null,
          instanceKey: null,
          interactive: false,
          hasDynamicHtml: true,
        },
      ],
    }),
    manifest,
  );
  assert.equal(spoofedInDynamic.editable, false);
  if (!spoofedInDynamic.editable) {
    assert.equal(spoofedInDynamic.reason, "dynamic-html");
  }

  // Decorative child inside mapped button bubbles cleanly.
  const bubbled = resolveSelectionToSource(
    makeBaseSelection({
      tag: "path",
      decorativeTarget: true,
      rawSourceAttr: null,
      sourceAttr: buttonEntry.sourceId,
      ancestors: [
        {
          tag: "svg",
          sourceAttr: null,
          instanceKey: null,
          interactive: false,
          hasDynamicHtml: false,
        },
        {
          tag: "button",
          sourceAttr: buttonEntry.sourceId,
          instanceKey: null,
          interactive: true,
          hasDynamicHtml: false,
        },
      ],
    }),
    manifest,
  );
  assert.equal(bubbled.editable, true);
  if (bubbled.editable) {
    assert.equal(bubbled.bubbledFromDecorativeChild, true);
    assert.equal(bubbled.sourceId, buttonEntry.sourceId);
  }

  // Repeated item with duplicate key locks Only this one.
  const dupKey = resolveSelectionToSource(
    makeBaseSelection({
      tag: "li",
      rawSourceAttr: liEntry.sourceId,
      sourceAttr: liEntry.sourceId,
      instanceKey: "tx-dup",
      duplicateKeyCount: 1,
      twinCount: 3,
    }),
    manifest,
  );
  assert.equal(dupKey.editable, true);
  if (dupKey.editable) {
    assert.equal(dupKey.scopes.all.allowed, true);
    assert.equal(dupKey.scopes.onlyThis.allowed, false);
    if (!dupKey.scopes.onlyThis.allowed) {
      assert.equal(dupKey.scopes.onlyThis.reason, "duplicate-stable-key");
    }
  }

  // CSS injection rejection & custom attribute names (data-src / data-copy).
  const cssAttempt = buildScopedEditCss(
    [
      {
        sourceId: liEntry.sourceId,
        scope: "all",
        prop: "backgroundColor",
        value: "#fff; } body { display: none } </style><script>alert(1)</script>",
      },
      {
        sourceId: liEntry.sourceId,
        scope: "only-this",
        instanceKey: "tx-102",
        prop: "borderRadius",
        value: 20,
      },
      {
        sourceId: liEntry.sourceId,
        scope: "all",
        prop: "borderRadius",
        value: 14,
      },
    ],
    manifest,
    { sourceAttr: "data-src", keyAttr: "data-copy" },
  );
  assert.equal(cssAttempt.rejected.length, 1);
  assert.equal(cssAttempt.applied.length, 2);
  assert.ok(cssAttempt.css.includes('[data-src="'));
  assert.ok(cssAttempt.css.includes('[data-copy="tx-102"]'));
  assert.ok(
    cssAttempt.css.indexOf("14px") < cssAttempt.css.indexOf("20px"),
    '"all" rule must precede "only-this" rule',
  );
  assert.ok(!cssAttempt.css.includes("</style"));

  const summaries = describeSourceEdit(
    [
      {
        sourceId: liEntry.sourceId,
        scope: "only-this",
        instanceKey: "tx-102",
        prop: "backgroundColor",
        value: "#eef2ff",
      },
    ],
    manifest,
    { [liEntry.sourceId]: 3 },
  );
  assert.equal(summaries.length, 1);
  assert.ok(summaries[0].summary.includes("src/TransferList.tsx:9"));
  assert.ok(summaries[0].summary.includes("Only this one (key=tx-102)"));

  console.log("[unit] protocol, AST instrumentation, resolver, CSS hardening, and scale math passed");
}

const SAMPLE_PHONE_APP_TSX = `import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

type TransferItem = {
  id: string;
  initials: string;
  name: string;
  amount: string;
};

const INITIAL_TRANSFERS: TransferItem[] = [
  { id: "tx-101", initials: "AL", name: "Alex Lin", amount: "$48.00" },
  { id: "tx-102", initials: "MK", name: "Maya Patel", amount: "$125.00" },
  { id: "tx-103", initials: "JR", name: "Jordan Reed", amount: "$19.50" },
];

const STATUS_BADGES = ["Instant", "Zero fee", "Verified"];

const RUNTIME_KEY_ITEMS: Array<{ id: string | undefined | null; label: string }> = [
  { id: undefined, label: "missing-undef" },
  { id: null, label: "missing-null" },
  { id: "rk-valid", label: "valid-key" },
];

const MANY_TWINS: Array<{ id: string; idx: number }> = Array.from(
  { length: 110 },
  (_, idx) => ({
    id: idx === 0 || idx === 105 ? "dup-105" : "twin-" + idx,
    idx,
  }),
);

// Uninstrumented helper (simulates external icon library) so clicking <path> inside
// the mapped <button> exercises decorative-child bubbling cleanly.
function SendIcon() {
  return React.createElement(
    "svg",
    { className: "send-icon", width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": "true" },
    React.createElement("path", {
      className: "send-icon-path",
      d: "M2 8h10M9 4l4 4-4 4",
      stroke: "currentColor",
      strokeWidth: 2,
      fill: "none",
    }),
  );
}

export function TransferCard() {
  const [recipient, setRecipient] = useState("");
  const [note, setNote] = useState("");
  const [instant, setInstant] = useState(false);
  const [submitCount, setSubmitCount] = useState(0);
  const [transfers, setTransfers] = useState<TransferItem[]>(INITIAL_TRANSFERS);
  const [prefersDark, setPrefersDark] = useState<boolean>(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const [themeChangeEvents, setThemeChangeEvents] = useState(0);
  const thirdPartyRef = useRef<HTMLDivElement>(null);
  const shadowHostRef = useRef<HTMLDivElement>(null);
  const tamperedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (ev: MediaQueryListEvent) => {
      setPrefersDark(Boolean(ev.matches));
      setThemeChangeEvents((c) => c + 1);
    };
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (thirdPartyRef.current && !thirdPartyRef.current.firstChild) {
      const box = document.createElement("div");
      box.id = "third-party-node";
      box.textContent = "Third-party rate widget";
      box.style.cssText = "padding:10px 12px;border-radius:10px;border:1px dashed #94a3b8;font-size:12px;";
      thirdPartyRef.current.appendChild(box);
    }
    if (!document.getElementById("third-party-portal")) {
      const portal = document.createElement("div");
      portal.id = "third-party-portal";
      portal.textContent = "Third-party portal widget";
      portal.style.cssText = "margin-top:12px;padding:10px 12px;border-radius:10px;border:1px dashed #64748b;font-size:12px;";
      document.body.appendChild(portal);
    }
    if (shadowHostRef.current && !shadowHostRef.current.shadowRoot) {
      const shadow = shadowHostRef.current.attachShadow({ mode: "open" });
      const inner = document.createElement("div");
      inner.id = "shadow-inner";
      inner.textContent = "Shadow DOM widget";
      inner.style.cssText = "padding:10px 12px;border-radius:10px;background:#e2e8f0;color:#0f172a;font-size:12px;";
      shadow.appendChild(inner);
    }
    if (tamperedRef.current && !tamperedRef.current.firstChild) {
      const fake = document.createElement("div");
      fake.id = "tampered-source-node";
      fake.setAttribute("data-studio-source", "../secrets.tsx:1:1");
      fake.textContent = "Tampered external source";
      fake.style.cssText = "padding:10px 12px;border-radius:10px;background:#fee2e2;color:#991b1b;font-size:12px;";
      tamperedRef.current.appendChild(fake);
    }
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitCount((c) => c + 1);
  };

  const handleReorder = () => {
    setTransfers((prev) => [prev[2], prev[0], prev[1]]);
  };

  const validSpoofSource = (window as unknown as { __VALID_ROW_SOURCE__?: string }).__VALID_ROW_SOURCE__ ?? "";

  return (
    <main className="app-shell">
      <header className="app-header">
        <h1 className="app-title">Send Money</h1>
        <span id="mql-status" data-prefers-dark={String(prefersDark)} data-events={String(themeChangeEvents)}>
          {prefersDark ? "Dark" : "Light"}
        </span>
      </header>

      <form className="transfer-form" onSubmit={handleSubmit}>
        <label className="field-label" htmlFor="recipient-input">Recipient</label>
        <input
          id="recipient-input"
          type="text"
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="Name or handle"
        />

        <label className="field-label" htmlFor="note-input">Note</label>
        <textarea
          id="note-input"
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Dinner split"
        />

        <label className="checkbox-row">
          <input
            id="instant-toggle"
            type="checkbox"
            checked={instant}
            onChange={(e) => setInstant(e.target.checked)}
          />
          <span>Instant delivery</span>
        </label>

        <div className="form-actions">
          <button id="submit-btn" type="submit" className="primary-btn">
            <SendIcon />
            Send transfer
          </button>
          <button id="reorder-btn" type="button" className="secondary-btn" onClick={handleReorder}>
            Reorder
          </button>
        </div>
        <p id="submit-count" className="meta">Submitted: {submitCount}</p>
      </form>

      <section className="list-section">
        <h2 className="section-title">Recent transfers</h2>
        <ul id="transfer-list" className="tx-list">
          {transfers.map((tx) => (
            <li key={tx.id} className="tx-row" data-test-row={tx.id}>
              <div className="tx-avatar" data-test-avatar={tx.id}>{tx.initials}</div>
              <div className="tx-body">
                <p className="tx-name">{tx.name}</p>
                <p className="tx-amount">{tx.amount}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="badge-section">
        <div className="badge-row">
          {STATUS_BADGES.map((label, idx) => (
            <span key={idx} className="status-badge" data-test-badge={idx}>
              {label}
            </span>
          ))}
        </div>
      </section>

      <section className="runtime-key-section">
        <div className="badge-row">
          {RUNTIME_KEY_ITEMS.map((item) => (
            <span key={item.id ?? item.label} className="runtime-key-chip" data-test-rkey={item.label}>
              {item.label}
            </span>
          ))}
        </div>
        <div className="badge-row">
          {RUNTIME_KEY_ITEMS.map((item) => (
            <span key={item.id as string} className="runtime-undef-chip" data-test-undef-key={item.label}>
              {item.label}
            </span>
          ))}
        </div>
      </section>

      <section className="many-twins-section">
        <div className="many-twins-grid">
          {MANY_TWINS.map((tw) => (
            <span key={tw.id} className="many-twin-chip" data-test-twin={tw.idx}>
              {tw.idx}
            </span>
          ))}
        </div>
      </section>

      <div
        id="dynamic-html-block"
        className="dynamic-block"
        dangerouslySetInnerHTML={{
          __html:
            "<p id='dynamic-html-inner'>Dynamic HTML receipt note</p>" +
            "<span id='dynamic-html-spoofed' data-studio-source='" +
            validSpoofSource +
            "'>Spoofed mapped child</span>",
        }}
      />

      <div ref={thirdPartyRef} />
      <div ref={shadowHostRef} id="shadow-host" />
      <div ref={tamperedRef} />
    </main>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<TransferCard />);
}
`;

interface BuiltHarness {
  manifest: SourceManifest;
  iframeSrcdoc: string;
  adoptedPortSrcdoc: string;
  hostBundleJs: string;
  sourceIds: {
    row: string;
    avatar: string;
    submitBtn: string;
    badge: string;
    runtimeUndef: string;
    manyTwin: string;
  };
}

async function buildRealReactHarness(): Promise<BuiltHarness> {
  // 1. Instrument the realistic TSX source directly with our AST emitter (ZERO hand-authored manifest!).
  const instrumented = instrumentJsxSource(
    "src/TransferCard.tsx",
    SAMPLE_PHONE_APP_TSX,
  );
  assert.equal(instrumented.skipped, undefined);
  assert.ok(instrumented.manifest.length > 10, "expected real manifest entries");
  const manifest = createSourceManifest(instrumented.manifest);

  const rowEntry = instrumented.manifest.find(
    (e) => e.label === "TransferCard · li" && e.kind === "repeated",
  );
  const avatarEntry = instrumented.manifest.find(
    (e) =>
      e.label === "TransferCard · div" &&
      e.kind === "repeated" &&
      new RegExp(
        `data-studio-source="${e.sourceId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" data-studio-key=\\{[^}]+\\(tx\\.id\\)\\} className="tx-avatar"`,
      ).test(instrumented.code),
  );
  const submitBtnEntry = instrumented.manifest.find(
    (e) =>
      e.label === "TransferCard · button" &&
      instrumented.code.includes(
        `data-studio-source="${e.sourceId}" id="submit-btn"`,
      ),
  );
  const badgeEntry = instrumented.manifest.find(
    (e) =>
      e.label === "TransferCard · span" &&
      e.kind === "repeated" &&
      instrumented.code.includes(
        `data-studio-source="${e.sourceId}" key={idx} className="status-badge"`,
      ),
  );
  const runtimeUndefEntry = instrumented.manifest.find(
    (e) =>
      e.label === "TransferCard · span" &&
      e.kind === "repeated" &&
      instrumented.code.includes(`data-studio-source="${e.sourceId}"`) &&
      instrumented.code
        .split("\n")
        [e.line - 1]?.includes('className="runtime-undef-chip"'),
  );
  const manyTwinEntry = instrumented.manifest.find(
    (e) =>
      e.label === "TransferCard · span" &&
      e.kind === "repeated" &&
      instrumented.code.includes(`data-studio-source="${e.sourceId}"`) &&
      instrumented.code
        .split("\n")
        [e.line - 1]?.includes('className="many-twin-chip"'),
  );

  assert.ok(rowEntry, "expected repeated row entry from AST");
  assert.ok(avatarEntry, "expected repeated avatar entry with propagated key from AST");
  assert.ok(submitBtnEntry, "expected submit button entry from AST");
  assert.ok(badgeEntry, "expected index-keyed badge entry from AST");
  assert.ok(runtimeUndefEntry, "expected runtime-undef-chip entry from AST");
  assert.ok(manyTwinEntry, "expected many-twin-chip entry from AST");

  // 2. Bundle the instrumented React/TSX app with esbuild + local React 19.
  const appBuild = await esbuild.build({
    stdin: {
      contents: instrumented.code,
      resolveDir: REPO_ROOT,
      sourcefile: "src/TransferCard.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    write: false,
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });
  const appJs = appBuild.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");

  // 3. Bundle the parent host controller using our real `lib/preview-bridge`.
  const hostEntry = `
    import {
      buildScopedEditCss,
      connectPreviewBridge,
      describeSourceEdit,
      mapIframeRectToHost,
      resolveSelectionToSource,
    } from "./lib/preview-bridge";

    (window as any).__STUDIO_HOST__ = {
      buildScopedEditCss,
      connectPreviewBridge,
      describeSourceEdit,
      mapIframeRectToHost,
      resolveSelectionToSource,
    };
  `;
  const hostBuild = await esbuild.build({
    stdin: {
      contents: hostEntry,
      resolveDir: REPO_ROOT,
      sourcefile: "host-entry.ts",
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    write: false,
  });
  const hostBundleJs = hostBuild.outputFiles[0].text.replace(
    /<\/script/gi,
    "<\\/script",
  );

  // 4. Build the opaque-origin srcdoc iframe HTML with our sandbox bridge + hostile security probe.
  const bridgeScript = buildSandboxBridgeScript({
    initialMode: "interact",
    initialTheme: "light",
  }).replace(/<\/script/gi, "<\\/script");

  const iframeSrcdoc = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  :root {
    --bg: #f8fafc;
    --surface: #ffffff;
    --text: #0f172a;
    --border: #cbd5e1;
    --accent: #2563eb;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1120;
      --surface: #1e293b;
      --text: #f8fafc;
      --border: #334155;
      --accent: #60a5fa;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: var(--bg);
    color: var(--text);
  }
  .app-shell { display: flex; flex-direction: column; gap: 12px; }
  .app-header { display: flex; justify-content: space-between; align-items: center; }
  .app-title { margin: 0; font-size: 20px; }
  .transfer-form { display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .field-label { font-size: 12px; font-weight: 600; }
  input[type="text"], textarea { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font-size: 14px; }
  .checkbox-row { display: flex; align-items: center; gap: 8px; font-size: 13px; }
  .form-actions { display: flex; gap: 8px; }
  .primary-btn { display: inline-flex; align-items: center; gap: 6px; padding: 10px 14px; border: 0; border-radius: 10px; background: var(--accent); color: #ffffff; font-weight: 600; }
  .secondary-btn { padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); color: var(--text); }
  .meta { margin: 0; font-size: 12px; }
  .section-title { margin: 0 0 6px; font-size: 14px; }
  .tx-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .tx-row { display: flex; align-items: center; gap: 10px; padding: 12px; border-radius: 10px; background: var(--surface); border: 1px solid var(--border); }
  .tx-avatar { width: 34px; height: 34px; border-radius: 10px; background: #dbeafe; color: #1d4ed8; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 12px; flex-shrink: 0; }
  .tx-name { margin: 0; font-weight: 600; font-size: 14px; }
  .tx-amount { margin: 2px 0 0; font-size: 12px; opacity: 0.8; }
  .badge-row { display: flex; gap: 8px; flex-wrap: wrap; }
  .status-badge, .runtime-key-chip, .runtime-undef-chip { padding: 4px 10px; border-radius: 999px; background: var(--surface); border: 1px solid var(--border); font-size: 12px; }
  .many-twins-grid { display: flex; flex-wrap: wrap; gap: 3px; max-height: 54px; overflow: hidden; }
  .many-twin-chip { padding: 2px 6px; border-radius: 6px; background: var(--surface); border: 1px solid var(--border); font-size: 11px; }
  .dynamic-block { padding: 10px 12px; border-radius: 10px; background: var(--surface); border: 1px solid var(--border); font-size: 12px; display: flex; flex-direction: column; gap: 6px; }
</style>
<script>${bridgeScript}</script>
</head>
<body>
<div id="root"></div>
<script>
  window.__BOOT_TOKEN__ = "boot-" + Math.random().toString(36).slice(2);
  window.__VALID_ROW_SOURCE__ = ${JSON.stringify(rowEntry.sourceId)};
  // Hostile sandbox escape probe: must fail inside opaque-origin sandbox.
  window.__HOSTILE_PROBE__ = (function () {
    var parentDomBlocked = false;
    var cookiesBlocked = false;
    var storageBlocked = false;
    try { void window.parent.document.title; } catch (_) { parentDomBlocked = true; }
    try {
      var leakedCookie = String(document.cookie || "");
      cookiesBlocked = leakedCookie === "" && leakedCookie.indexOf("parent_only_cookie") === -1;
    } catch (_) { cookiesBlocked = true; }
    try {
      var leakedStorage = window.localStorage.getItem("studio_secret");
      storageBlocked = leakedStorage === null;
    } catch (_) { storageBlocked = true; }
    // Attempt forged window.parent.postMessage (must be ignored/rejected by parent controller).
    try {
      window.parent.postMessage({ type: "mode-ack", mode: "edit", theme: "dark" }, "*");
      window.parent.postMessage({ type: "studio-preview-bridge-ready", protocolVersion: 1 }, "*");
    } catch (_) {}
    return {
      origin: String(window.location.origin),
      parentDomBlocked: parentDomBlocked,
      cookiesBlocked: cookiesBlocked,
      storageBlocked: storageBlocked,
    };
  })();
</script>
<script>${appJs}</script>
</body>
</html>`;

  const adoptedPortSrcdoc = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<script>
  (function () {
    var ch = new MessageChannel();
    window.__STUDIO_BRIDGE_PORT__ = ch.port1;
    window.__ADOPTED_PEER_MESSAGES__ = [];
    ch.port2.onmessage = function (ev) {
      window.__ADOPTED_PEER_MESSAGES__.push(ev.data);
    };
  })();
</script>
<script>${bridgeScript}</script>
<script>
  window.__PORT_PROP_PRESENT_AFTER_ADOPT__ = "__STUDIO_BRIDGE_PORT__" in window;
  window.__PORT_VALUE_AFTER_ADOPT__ = window.__STUDIO_BRIDGE_PORT__;
</script>
</head>
<body>adopted-port-check</body>
</html>`;

  return {
    manifest,
    iframeSrcdoc,
    adoptedPortSrcdoc,
    hostBundleJs,
    sourceIds: {
      row: rowEntry.sourceId,
      avatar: avatarEntry.sourceId,
      submitBtn: submitBtnEntry.sourceId,
      badge: badgeEntry.sourceId,
      runtimeUndef: runtimeUndefEntry.sourceId,
      manyTwin: manyTwinEntry.sourceId,
    },
  };
}

function buildHostPageHtml(
  harness: BuiltHarness,
  scale: number,
  frameWidth: number,
  frameHeight: number,
): string {
  const safeSrcdoc = JSON.stringify(harness.iframeSrcdoc).replace(
    /</g,
    "\\u003c",
  );
  const safeAdoptedSrcdoc = JSON.stringify(harness.adoptedPortSrcdoc).replace(
    /</g,
    "\\u003c",
  );
  const safeManifest = JSON.stringify(harness.manifest).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Preview Bridge Proof Host</title>
<style>
  html, body { margin: 0; padding: 0; background: #0f172a; }
  #frame-stage {
    position: relative;
    margin: 12px 0 0 0;
    width: ${Math.round(frameWidth * scale)}px;
    height: ${Math.round(frameHeight * scale)}px;
    overflow: clip;
  }
  #frame-scaler {
    width: ${frameWidth}px;
    height: ${frameHeight}px;
    transform-origin: top left;
    transform: scale(${scale});
  }
  #preview-iframe {
    width: ${frameWidth}px;
    height: ${frameHeight}px;
    border: 0;
    display: block;
  }
  #adopted-port-iframe {
    position: fixed;
    left: -9999px;
    top: -9999px;
    width: 1px;
    height: 1px;
    border: 0;
  }
  #host-overlay-box {
    position: fixed;
    pointer-events: none;
    border: 2px solid #22c55e;
    box-sizing: border-box;
    display: none;
    z-index: 9999;
  }
</style>
<script>${harness.hostBundleJs}</script>
</head>
<body>
<div id="frame-stage">
  <div id="frame-scaler">
    <iframe id="preview-iframe" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"></iframe>
  </div>
</div>
<iframe id="adopted-port-iframe" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<div id="host-overlay-box"></div>
<script>
  document.cookie = "studio_secret=parent_only_cookie; path=/";
  try { window.localStorage.setItem("studio_secret", "parent_only_storage"); } catch (_) {}

  window.__PROOF__ = {
    scale: ${scale},
    loadCount: 0,
    readyMsg: null,
    modeAcks: [],
    selections: [],
    resolvedSelections: [],
    rejectedMessages: [],
    lastHostRect: null,
    manifest: ${safeManifest},
    edits: [],
    revision: 0,
  };

  const iframe = document.getElementById("preview-iframe");
  const overlayBox = document.getElementById("host-overlay-box");
  iframe.addEventListener("load", () => {
    window.__PROOF__.loadCount += 1;
  });

  const hostApi = window.__STUDIO_HOST__;
  const controller = hostApi.connectPreviewBridge(iframe, {
    onMessage: (msg) => {
      if (msg.type === "bridge-ready") {
        window.__PROOF__.readyMsg = msg;
      } else if (msg.type === "mode-ack") {
        window.__PROOF__.modeAcks.push(msg);
      } else if (msg.type === "element-selected") {
        window.__PROOF__.selections.push(msg.selection);
        const resolved = hostApi.resolveSelectionToSource(
          msg.selection,
          window.__PROOF__.manifest,
        );
        window.__PROOF__.resolvedSelections.push(resolved);
        const iframeRect = iframe.getBoundingClientRect();
        const hostRect = hostApi.mapIframeRectToHost(
          msg.selection.targetRect,
          { x: iframeRect.left, y: iframeRect.top },
          window.__PROOF__.scale,
        );
        window.__PROOF__.lastHostRect = hostRect;
        overlayBox.style.display = "block";
        overlayBox.style.left = hostRect.x + "px";
        overlayBox.style.top = hostRect.y + "px";
        overlayBox.style.width = hostRect.width + "px";
        overlayBox.style.height = hostRect.height + "px";
      }
    },
    onRejectedMessage: (raw) => {
      window.__PROOF__.rejectedMessages.push(raw);
    },
  });

  window.__PROOF__.controller = controller;
  window.__PROOF__.applySourceEdits = (edits) => {
    window.__PROOF__.edits = edits;
    window.__PROOF__.revision += 1;
    const res = hostApi.buildScopedEditCss(edits, window.__PROOF__.manifest);
    controller.applyEdits(res.css, window.__PROOF__.revision);
    return res;
  };
  window.__PROOF__.describeSourceEdits = (edits, twinCounts) => {
    return hostApi.describeSourceEdit(edits, window.__PROOF__.manifest, twinCounts);
  };

  iframe.srcdoc = ${safeSrcdoc};
  document.getElementById("adopted-port-iframe").srcdoc = ${safeAdoptedSrcdoc};
</script>
</body>
</html>`;
}

async function waitForSelectionCount(
  page: Page,
  expectedCount: number,
): Promise<ResolvedSelection> {
  await page.waitForFunction(
    (count) =>
      ((window as unknown as { __PROOF__: { resolvedSelections: unknown[] } })
        .__PROOF__.resolvedSelections.length >= count),
    expectedCount,
    { timeout: 10_000 },
  );
  return page.evaluate(() => {
    const list = (
      window as unknown as {
        __PROOF__: { resolvedSelections: ResolvedSelection[] };
      }
    ).__PROOF__.resolvedSelections;
    return list[list.length - 1];
  });
}

async function tapInsidePreview(
  page: Page,
  iframeFrame: import("playwright").Frame,
  selector: string,
  scale: number,
  options?: { shadowHost?: string; fractionX?: number; fractionY?: number },
): Promise<BridgeRect> {
  const innerRect = await iframeFrame.evaluate(
    async ({ sel, shadowHost }) => {
      const hostEl = shadowHost
        ? (document.querySelector(shadowHost) as HTMLElement | null)
        : null;
      const root: ParentNode = hostEl?.shadowRoot ?? document;
      const el = root.querySelector(sel) as HTMLElement | null;
      if (!el) throw new Error(`Element not found in preview: ${sel}`);
      (hostEl ?? el).scrollIntoView({ block: "center", inline: "nearest" });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    },
    { sel: selector, shadowHost: options?.shadowHost ?? null },
  );

  const iframeBox = await page.evaluate(() => {
    const r = document.getElementById("preview-iframe")!.getBoundingClientRect();
    return { x: r.left, y: r.top };
  });

  const hostRect = mapIframeRectToHost(innerRect, iframeBox, scale);
  const fx = options?.fractionX ?? 0.5;
  const fy = options?.fractionY ?? 0.5;
  const tapX = hostRect.x + hostRect.width * fx;
  const tapY = hostRect.y + hostRect.height * fy;

  await page.touchscreen.tap(tapX, tapY);
  return hostRect;
}

async function runBrowserSuite(options: {
  label: string;
  browserType: BrowserType;
  browserKind: "chromium" | "webkit";
  viewport: { width: number; height: number };
  scale: number;
  baseUrl: string;
  harness: BuiltHarness;
}): Promise<void> {
  const executablePath = resolveBrowserExecutable(options.browserKind);
  const browser = await options.browserType.launch({
    headless: true,
    executablePath,
  });

  try {
    const context = await browser.newContext({
      viewport: options.viewport,
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    const frameHeight = Math.floor((options.viewport.height - 20) / options.scale);
    const url = `${options.baseUrl}/?scale=${options.scale}&height=${frameHeight}`;
    await page.goto(url, { waitUntil: "domcontentloaded" });

    // Wait for bridge-ready handshake & React mount inside opaque-origin iframe.
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { __PROOF__: { readyMsg: unknown } }).__PROOF__
            .readyMsg,
        ),
      { timeout: 10_000 },
    );

    const frame = page.frameLocator("#preview-iframe");
    await frame.locator("#recipient-input").waitFor({ state: "visible" });

    // 1. Security checks: opaque origin, hostile probe blocked, forged postMessages rejected,
    //    and pre-established window.__STUDIO_BRIDGE_PORT__ deleted immediately after adoption.
    const readyAndProbe = await page.evaluate(() => {
      const p = (
        window as unknown as {
          __PROOF__: {
            readyMsg: { origin: string; mode: string; theme: string };
            loadCount: number;
            rejectedMessages: unknown[];
          };
        }
      ).__PROOF__;
      return {
        readyMsg: p.readyMsg,
        loadCount: p.loadCount,
        rejectedCount: p.rejectedMessages.length,
      };
    });
    assert.equal(readyAndProbe.readyMsg.origin, "null");
    assert.equal(readyAndProbe.readyMsg.mode, "interact");
    assert.equal(readyAndProbe.readyMsg.theme, "light");
    assert.equal(readyAndProbe.loadCount, 1);
    assert.ok(
      readyAndProbe.rejectedCount >= 1,
      `${options.label}: expected forged window.postMessage attempts to be rejected`,
    );

    const previewHandle = await page.locator("#preview-iframe").elementHandle();
    const iframeFrame = await previewHandle?.contentFrame();
    assert.ok(iframeFrame, `${options.label}: expected #preview-iframe child frame`);

    const adoptedHandle = await page
      .locator("#adopted-port-iframe")
      .elementHandle();
    const adoptedFrame = await adoptedHandle?.contentFrame();
    assert.ok(adoptedFrame, `${options.label}: expected #adopted-port-iframe child frame`);
    await adoptedFrame.waitForFunction(
      () =>
        Array.isArray(
          (window as unknown as { __ADOPTED_PEER_MESSAGES__?: unknown[] })
            .__ADOPTED_PEER_MESSAGES__,
        ) &&
        ((window as unknown as { __ADOPTED_PEER_MESSAGES__: unknown[] })
          .__ADOPTED_PEER_MESSAGES__.length >= 1),
      { timeout: 10_000 },
    );
    const adoptedState = await adoptedFrame.evaluate(() => ({
      propPresent: (
        window as unknown as { __PORT_PROP_PRESENT_AFTER_ADOPT__: boolean }
      ).__PORT_PROP_PRESENT_AFTER_ADOPT__,
      propValue: (
        window as unknown as { __PORT_VALUE_AFTER_ADOPT__: unknown }
      ).__PORT_VALUE_AFTER_ADOPT__,
      peerMessages: (
        window as unknown as {
          __ADOPTED_PEER_MESSAGES__: Array<{ type: string }>;
        }
      ).__ADOPTED_PEER_MESSAGES__,
    }));
    assert.equal(
      adoptedState.propPresent,
      false,
      `${options.label}: window.__STUDIO_BRIDGE_PORT__ must be deleted immediately after adoption`,
    );
    assert.equal(adoptedState.propValue, undefined);
    assert.equal(adoptedState.peerMessages[0]?.type, "bridge-ready");

    const probeResult = await iframeFrame.evaluate(() => {
      const w = window as unknown as {
        __BOOT_TOKEN__: string;
        __HOSTILE_PROBE__: {
          origin: string;
          parentDomBlocked: boolean;
          cookiesBlocked: boolean;
          storageBlocked: boolean;
        };
      };
      return {
        bootToken: w.__BOOT_TOKEN__,
        probe: w.__HOSTILE_PROBE__,
      };
    });
    assert.equal(probeResult.probe.origin, "null");
    assert.equal(probeResult.probe.parentDomBlocked, true);
    assert.equal(probeResult.probe.cookiesBlocked, true);
    assert.equal(probeResult.probe.storageBlocked, true);

    // 2. Real user interaction in Interact mode: type into input & textarea, toggle checkbox, submit.
    await frame.locator("#recipient-input").fill("Maya Patel");
    await frame.locator("#note-input").fill("Split dinner invoice");
    await tapInsidePreview(page, iframeFrame, "#instant-toggle", options.scale);
    await tapInsidePreview(page, iframeFrame, "#submit-btn", options.scale);
    await frame.locator("#submit-count").waitFor({ state: "visible" });
    assert.equal(
      await frame.locator("#submit-count").textContent(),
      "Submitted: 1",
    );

    // 3. Switch to Edit mode & toggle Light -> Dark live (check colorScheme, data-theme,
    //    @media (prefers-color-scheme: dark), AND window.matchMedia change listener, 0 reloads!).
    await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __PROOF__: {
            controller: {
              setMode: (m: "interact" | "edit") => void;
              setTheme: (t: "light" | "dark") => void;
            };
          };
        }
      ).__PROOF__.controller;
      ctrl.setMode("edit");
      ctrl.setTheme("dark");
    });

    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            __PROOF__: { modeAcks: Array<{ mode: string; theme: string }> };
          }
        ).__PROOF__.modeAcks.some(
          (a) => a.mode === "edit" && a.theme === "dark",
        ),
      { timeout: 10_000 },
    );

    const darkThemeState = await iframeFrame.evaluate(() => ({
      dataTheme: document.documentElement.dataset.theme,
      colorScheme: document.documentElement.style.colorScheme,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      mqlMatches: window.matchMedia("(prefers-color-scheme: dark)").matches,
      mqlBadgeDark:
        document.getElementById("mql-status")?.getAttribute("data-prefers-dark"),
      mqlEvents:
        document.getElementById("mql-status")?.getAttribute("data-events"),
    }));
    assert.equal(darkThemeState.dataTheme, "dark");
    assert.equal(darkThemeState.colorScheme, "dark");
    assert.equal(
      darkThemeState.bodyBg,
      "rgb(11, 17, 32)",
      `${options.label}: @media (prefers-color-scheme: dark) CSS must update live without reload`,
    );
    assert.equal(darkThemeState.mqlMatches, true);
    assert.equal(darkThemeState.mqlBadgeDark, "true");
    assert.ok(Number(darkThemeState.mqlEvents) >= 1);

    // 4. Select tx-102 row in Edit mode (tap the right-center area of the li row with real touch!).
    let selCount = 0;
    await tapInsidePreview(
      page,
      iframeFrame,
      '[data-test-row="tx-102"]',
      options.scale,
      { fractionX: 0.9, fractionY: 0.5 },
    );
    selCount += 1;
    const rowResolved = await waitForSelectionCount(page, selCount);
    assert.equal(rowResolved.editable, true);
    if (rowResolved.editable) {
      assert.equal(rowResolved.sourceId, options.harness.sourceIds.row);
      assert.equal(rowResolved.instanceKey, "tx-102");
      assert.equal(rowResolved.scopes.all.allowed, true);
      assert.equal(rowResolved.scopes.all.count, 3);
      assert.equal(rowResolved.scopes.onlyThis.allowed, true);
    }

    // Verify mapIframeRectToHost aligns within <= 1px on both 1x and scaled (360/390) frames:
    // 1) Host overlay box rendered from mapIframeRectToHost matches scaled iframe geometry <= 1px.
    // 2) Tapping the mapped HOST viewport coordinates via page.touchscreen.tap() actually hits tx-102!
    const innerRowRect = await iframeFrame.evaluate(() => {
      const r = document
        .querySelector('[data-test-row="tx-102"]')!
        .getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const hostGeom = await page.evaluate(() => {
      const iframeEl = document.getElementById("preview-iframe")!;
      const overlayEl = document.getElementById("host-overlay-box")!;
      const ir = iframeEl.getBoundingClientRect();
      const or = overlayEl.getBoundingClientRect();
      return {
        iframeRect: { x: ir.left, y: ir.top, width: ir.width, height: ir.height },
        overlayRect: { x: or.left, y: or.top, width: or.width, height: or.height },
        hostMappedRect: (
          window as unknown as {
            __PROOF__: { lastHostRect: BridgeRect | null };
          }
        ).__PROOF__.lastHostRect,
      };
    });
    assert.ok(hostGeom.hostMappedRect);
    assert.ok(
      Math.abs(hostGeom.iframeRect.width - 390 * options.scale) <= 1.0,
      `${options.label}: expected scaled iframe width ${390 * options.scale}, got ${hostGeom.iframeRect.width}`,
    );
    const expectedX = hostGeom.iframeRect.x + innerRowRect.x * options.scale;
    const expectedY = hostGeom.iframeRect.y + innerRowRect.y * options.scale;
    const expectedW = innerRowRect.width * options.scale;
    const expectedH = innerRowRect.height * options.scale;
    assert.ok(
      Math.abs(hostGeom.overlayRect.x - expectedX) <= 1.0 &&
        Math.abs(hostGeom.overlayRect.y - expectedY) <= 1.0 &&
        Math.abs(hostGeom.overlayRect.width - expectedW) <= 1.0 &&
        Math.abs(hostGeom.overlayRect.height - expectedH) <= 1.0,
      `${options.label}: host overlay rect ${JSON.stringify(hostGeom.overlayRect)} drifted from expected scaled rect`,
    );
    // Real host-viewport coordinate tap inside the mapped row's right-center space must hit tx-102!
    await page.touchscreen.tap(
      hostGeom.hostMappedRect.x + hostGeom.hostMappedRect.width - 16,
      hostGeom.hostMappedRect.y + hostGeom.hostMappedRect.height * 0.5,
    );
    selCount += 1;
    const hostCoordResolved = await waitForSelectionCount(page, selCount);
    assert.equal(hostCoordResolved.editable, true);
    if (hostCoordResolved.editable) {
      assert.equal(hostCoordResolved.sourceId, options.harness.sourceIds.row);
      assert.equal(hostCoordResolved.instanceKey, "tx-102");
    }

    // 5. Select nested avatar child inside tx-102 -> verify propagated stable key allows Only this one!
    await tapInsidePreview(
      page,
      iframeFrame,
      '[data-test-avatar="tx-102"]',
      options.scale,
    );
    selCount += 1;
    const avatarResolved = await waitForSelectionCount(page, selCount);
    assert.equal(avatarResolved.editable, true);
    if (avatarResolved.editable) {
      assert.equal(avatarResolved.sourceId, options.harness.sourceIds.avatar);
      assert.equal(avatarResolved.instanceKey, "tx-102");
      assert.equal(avatarResolved.scopes.all.allowed, true);
      assert.equal(avatarResolved.scopes.all.count, 3);
      assert.equal(avatarResolved.scopes.onlyThis.allowed, true);
    }

    // 6. Apply edits:
    //    - "All 3" rows: borderRadius 18px + backgroundColor #1e3a8a
    //    - "Only this one" (tx-102 row): backgroundColor #312e81
    //    - "Only this one" (tx-102 nested avatar): backgroundColor #f59e0b
    //    - Malicious CSS injection attempt -> rejected!
    const edits: SourceEdit[] = [
      {
        sourceId: options.harness.sourceIds.row,
        scope: "all",
        prop: "borderRadius",
        value: 18,
      },
      {
        sourceId: options.harness.sourceIds.row,
        scope: "all",
        prop: "backgroundColor",
        value: "#1e3a8a",
      },
      {
        sourceId: options.harness.sourceIds.row,
        scope: "only-this",
        instanceKey: "tx-102",
        prop: "backgroundColor",
        value: "#312e81",
      },
      {
        sourceId: options.harness.sourceIds.avatar,
        scope: "only-this",
        instanceKey: "tx-102",
        prop: "backgroundColor",
        value: "#f59e0b",
      },
      {
        sourceId: options.harness.sourceIds.row,
        scope: "all",
        prop: "color",
        value: "#fff; } body { background: url(javascript:alert(1)) }",
      },
    ];

    const cssResult = await page.evaluate((payload) => {
      return (
        window as unknown as {
          __PROOF__: {
            applySourceEdits: (e: SourceEdit[]) => {
              applied: unknown[];
              rejected: unknown[];
            };
          };
        }
      ).__PROOF__.applySourceEdits(payload);
    }, edits);
    assert.equal(cssResult.applied.length, 4);
    assert.equal(cssResult.rejected.length, 1);

    // Wait deterministically for async MessageChannel CSS delivery & style recalc (avoids Mobile WebKit paint race).
    await iframeFrame.waitForFunction(
      () => {
        const styleEl = document.querySelector("style[data-studio-bridge-edits]");
        const r1 = document.querySelector('[data-test-row="tx-101"]');
        const a2 = document.querySelector('[data-test-avatar="tx-102"]');
        return Boolean(
          styleEl &&
            styleEl.textContent &&
            r1 &&
            a2 &&
            getComputedStyle(r1).borderRadius === "18px" &&
            getComputedStyle(a2).backgroundColor === "rgb(245, 158, 11)",
        );
      },
      undefined,
      { timeout: 10_000 },
    );

    const stylesBeforeReorder = await iframeFrame.evaluate(() => {
      const r1 = document.querySelector('[data-test-row="tx-101"]')!;
      const r2 = document.querySelector('[data-test-row="tx-102"]')!;
      const a1 = document.querySelector('[data-test-avatar="tx-101"]')!;
      const a2 = document.querySelector('[data-test-avatar="tx-102"]')!;
      return {
        r1Radius: getComputedStyle(r1).borderRadius,
        r1Bg: getComputedStyle(r1).backgroundColor,
        r2Bg: getComputedStyle(r2).backgroundColor,
        a1Bg: getComputedStyle(a1).backgroundColor,
        a2Bg: getComputedStyle(a2).backgroundColor,
      };
    });
    assert.equal(stylesBeforeReorder.r1Radius, "18px");
    assert.equal(stylesBeforeReorder.r1Bg, "rgb(30, 58, 138)");
    assert.equal(stylesBeforeReorder.r2Bg, "rgb(49, 46, 129)");
    assert.equal(stylesBeforeReorder.a1Bg, "rgb(219, 234, 254)");
    assert.equal(stylesBeforeReorder.a2Bg, "rgb(245, 158, 11)");

    // 7. Tap index-keyed badge -> All 3 allowed, Only this one locked missing-stable-key!
    await tapInsidePreview(
      page,
      iframeFrame,
      '[data-test-badge="1"]',
      options.scale,
    );
    selCount += 1;
    const badgeResolved = await waitForSelectionCount(page, selCount);
    assert.equal(badgeResolved.editable, true);
    if (badgeResolved.editable) {
      assert.equal(badgeResolved.sourceId, options.harness.sourceIds.badge);
      assert.equal(badgeResolved.scopes.all.allowed, true);
      assert.equal(badgeResolved.scopes.all.count, 3);
      assert.equal(badgeResolved.scopes.onlyThis.allowed, false);
      if (!badgeResolved.scopes.onlyThis.allowed) {
        assert.equal(badgeResolved.scopes.onlyThis.reason, "missing-stable-key");
      }
    }

    // 7b. Runtime undefined/null key omitted from DOM (never "undefined"/"null") -> missing-stable-key read-only!
    const runtimeKeyAttrs = await iframeFrame.evaluate(() => ({
      undefAttr: document
        .querySelector('[data-test-undef-key="missing-undef"]')
        ?.getAttribute("data-studio-key"),
      nullAttr: document
        .querySelector('[data-test-undef-key="missing-null"]')
        ?.getAttribute("data-studio-key"),
      validAttr: document
        .querySelector('[data-test-undef-key="valid-key"]')
        ?.getAttribute("data-studio-key"),
    }));
    assert.equal(runtimeKeyAttrs.undefAttr, null);
    assert.equal(runtimeKeyAttrs.nullAttr, null);
    assert.equal(runtimeKeyAttrs.validAttr, "rk-valid");

    await tapInsidePreview(
      page,
      iframeFrame,
      '[data-test-undef-key="missing-undef"]',
      options.scale,
    );
    selCount += 1;
    const undefKeyResolved = await waitForSelectionCount(page, selCount);
    assert.equal(undefKeyResolved.editable, true);
    if (undefKeyResolved.editable) {
      assert.equal(
        undefKeyResolved.sourceId,
        options.harness.sourceIds.runtimeUndef,
      );
      assert.equal(undefKeyResolved.scopes.all.allowed, true);
      assert.equal(undefKeyResolved.scopes.onlyThis.allowed, false);
      if (!undefKeyResolved.scopes.onlyThis.allowed) {
        assert.equal(
          undefKeyResolved.scopes.onlyThis.reason,
          "missing-stable-key",
        );
      }
    }

    // 7c. >100 twins (110 total) with duplicate key at index 105 -> exact twinCount 110,
    //     twinRects capped at 100, duplicateKeyCount === 1, Only this one locked duplicate-stable-key!
    await tapInsidePreview(
      page,
      iframeFrame,
      '[data-test-twin="0"]',
      options.scale,
    );
    selCount += 1;
    const manyTwinResolved = await waitForSelectionCount(page, selCount);
    const manyTwinRaw = await page.evaluate(() => {
      const list = (
        window as unknown as {
          __PROOF__: { selections: SelectionPayload[] };
        }
      ).__PROOF__.selections;
      return list[list.length - 1];
    });
    assert.equal(manyTwinRaw.twinCount, 110);
    assert.equal(manyTwinRaw.twinRects.length, 100);
    assert.equal(manyTwinRaw.duplicateKeyCount, 1);
    assert.equal(manyTwinResolved.editable, true);
    if (manyTwinResolved.editable) {
      assert.equal(manyTwinResolved.sourceId, options.harness.sourceIds.manyTwin);
      assert.equal(manyTwinResolved.scopes.all.allowed, true);
      assert.equal(manyTwinResolved.scopes.all.count, 110);
      assert.equal(manyTwinResolved.scopes.onlyThis.allowed, false);
      if (!manyTwinResolved.scopes.onlyThis.allowed) {
        assert.equal(
          manyTwinResolved.scopes.onlyThis.reason,
          "duplicate-stable-key",
        );
      }
    }

    // 8. Tap dangerouslySetInnerHTML block AND a descendant carrying a valid manifest source -> BOTH dynamic-html read-only!
    await tapInsidePreview(
      page,
      iframeFrame,
      "#dynamic-html-inner",
      options.scale,
    );
    selCount += 1;
    const dynResolved = await waitForSelectionCount(page, selCount);
    assert.equal(dynResolved.editable, false);
    if (!dynResolved.editable) {
      assert.equal(dynResolved.reason, "dynamic-html");
    }

    await tapInsidePreview(
      page,
      iframeFrame,
      "#dynamic-html-spoofed",
      options.scale,
    );
    selCount += 1;
    const dynSpoofedResolved = await waitForSelectionCount(page, selCount);
    assert.equal(dynSpoofedResolved.editable, false);
    if (!dynSpoofedResolved.editable) {
      assert.equal(dynSpoofedResolved.reason, "dynamic-html");
    }

    // 9. Tap decorative <svg> inside mapped submit <button> -> bubbles cleanly to submit button!
    await tapInsidePreview(
      page,
      iframeFrame,
      "#submit-btn .send-icon",
      options.scale,
    );
    selCount += 1;
    const btnBubbled = await waitForSelectionCount(page, selCount);
    assert.equal(btnBubbled.editable, true);
    if (btnBubbled.editable) {
      assert.equal(btnBubbled.sourceId, options.harness.sourceIds.submitBtn);
      assert.equal(btnBubbled.bubbledFromDecorativeChild, true);
    }

    // 10. Tap nested unmapped 3rd-party node (ambiguous-source), top-level unmapped 3rd-party
    //     portal node (unmapped-source), Shadow DOM node (shadow-dom), and tampered ../secrets.tsx node.
    await tapInsidePreview(
      page,
      iframeFrame,
      "#third-party-node",
      options.scale,
    );
    selCount += 1;
    const thirdPartyNested = await waitForSelectionCount(page, selCount);
    assert.equal(thirdPartyNested.editable, false);
    if (!thirdPartyNested.editable) {
      assert.equal(thirdPartyNested.reason, "ambiguous-source");
    }

    await tapInsidePreview(
      page,
      iframeFrame,
      "#third-party-portal",
      options.scale,
    );
    selCount += 1;
    const thirdPartyPortal = await waitForSelectionCount(page, selCount);
    assert.equal(thirdPartyPortal.editable, false);
    if (!thirdPartyPortal.editable) {
      assert.equal(thirdPartyPortal.reason, "unmapped-source");
    }

    await tapInsidePreview(page, iframeFrame, "#shadow-inner", options.scale, {
      shadowHost: "#shadow-host",
    });
    selCount += 1;
    const shadowResolved = await waitForSelectionCount(page, selCount);
    assert.equal(
      shadowResolved.editable,
      false,
      `${options.label}: expected shadow-dom read-only, got ${JSON.stringify(shadowResolved)}`,
    );
    if (!shadowResolved.editable) {
      assert.equal(shadowResolved.reason, "shadow-dom");
    }

    await tapInsidePreview(
      page,
      iframeFrame,
      "#tampered-source-node",
      options.scale,
    );
    selCount += 1;
    const tamperedResolved = await waitForSelectionCount(page, selCount);
    assert.equal(tamperedResolved.editable, false);
    if (!tamperedResolved.editable) {
      assert.equal(tamperedResolved.reason, "unverified-manifest");
    }

    // 11. Switch back to Interact mode & Light theme, click real React Reorder button!
    await page.evaluate(() => {
      const ctrl = (
        window as unknown as {
          __PROOF__: {
            controller: {
              setMode: (m: "interact" | "edit") => void;
              setTheme: (t: "light" | "dark") => void;
            };
          };
        }
      ).__PROOF__.controller;
      ctrl.setMode("interact");
      ctrl.setTheme("light");
    });

    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            __PROOF__: { modeAcks: Array<{ mode: string; theme: string }> };
          }
        ).__PROOF__.modeAcks.some(
          (a) => a.mode === "interact" && a.theme === "light",
        ),
      { timeout: 10_000 },
    );

    await tapInsidePreview(page, iframeFrame, "#reorder-btn", options.scale);

    // Verify:
    // - Order changed: tx-103, tx-101, tx-102
    // - Only this one edits STAYED attached to tx-102 row & tx-102 avatar!
    // - 0 iframe reloads (loadCount === 1, identical __BOOT_TOKEN__)
    // - 100% form-state survival (recipient, note, instant checkbox, submitCount)
    // - Light theme restored live (bodyBg + matchMedia false)
    const afterReorder = await iframeFrame.evaluate(() => {
      const order = Array.from(document.querySelectorAll("[data-test-row]")).map(
        (el) => el.getAttribute("data-test-row"),
      );
      const r1 = document.querySelector('[data-test-row="tx-101"]')!;
      const r2 = document.querySelector('[data-test-row="tx-102"]')!;
      const a2 = document.querySelector('[data-test-avatar="tx-102"]')!;
      const recipient = (
        document.getElementById("recipient-input") as HTMLInputElement
      ).value;
      const note = (
        document.getElementById("note-input") as HTMLTextAreaElement
      ).value;
      const instant = (
        document.getElementById("instant-toggle") as HTMLInputElement
      ).checked;
      const submitText = document.getElementById("submit-count")?.textContent;
      return {
        bootToken: (window as unknown as { __BOOT_TOKEN__: string })
          .__BOOT_TOKEN__,
        order,
        r1Bg: getComputedStyle(r1).backgroundColor,
        r2Bg: getComputedStyle(r2).backgroundColor,
        a2Bg: getComputedStyle(a2).backgroundColor,
        recipient,
        note,
        instant,
        submitText,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        mqlMatches: window.matchMedia("(prefers-color-scheme: dark)").matches,
      };
    });

    const finalLoadCount = await page.evaluate(
      () => (window as unknown as { __PROOF__: { loadCount: number } }).__PROOF__.loadCount,
    );

    assert.equal(finalLoadCount, 1, `${options.label}: iframe must never reload`);
    assert.equal(afterReorder.bootToken, probeResult.bootToken);
    assert.deepEqual(afterReorder.order, ["tx-103", "tx-101", "tx-102"]);
    assert.equal(afterReorder.r1Bg, "rgb(30, 58, 138)");
    assert.equal(afterReorder.r2Bg, "rgb(49, 46, 129)");
    assert.equal(afterReorder.a2Bg, "rgb(245, 158, 11)");
    assert.equal(afterReorder.recipient, "Maya Patel");
    assert.equal(afterReorder.note, "Split dinner invoice");
    assert.equal(afterReorder.instant, true);
    assert.equal(afterReorder.submitText, "Submitted: 1");
    assert.equal(afterReorder.bodyBg, "rgb(248, 250, 252)");
    assert.equal(afterReorder.mqlMatches, false);

    console.log(
      `[browser] ${options.label} passed (0 reloads, 100% form-state survival, AST manifest + reorder + scaled overlay + fail-closed)`,
    );
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  runUnitAndAstChecks();

  const harness = await buildRealReactHarness();
  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const scaleParam = Number.parseFloat(
      parsedUrl.searchParams.get("scale") ?? "1",
    );
    const scale =
      Number.isFinite(scaleParam) && scaleParam > 0 ? scaleParam : 1;
    const heightParam = Number.parseInt(
      parsedUrl.searchParams.get("height") ?? "820",
      10,
    );
    const frameHeight =
      Number.isFinite(heightParam) && heightParam > 200 ? heightParam : 820;
    const html = buildHostPageHtml(harness, scale, 390, frameHeight);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await runBrowserSuite({
      label: "Chromium Mobile 390x844 (scale=1)",
      browserType: chromium,
      browserKind: "chromium",
      viewport: { width: 390, height: 844 },
      scale: 1,
      baseUrl,
      harness,
    });

    await runBrowserSuite({
      label: "Chromium Mobile 360x740 (scaled 360/390=0.9231)",
      browserType: chromium,
      browserKind: "chromium",
      viewport: { width: 360, height: 740 },
      scale: 360 / 390,
      baseUrl,
      harness,
    });

    await runBrowserSuite({
      label: "Mobile WebKit 390x844 (scale=1)",
      browserType: webkit,
      browserKind: "webkit",
      viewport: { width: 390, height: 844 },
      scale: 1,
      baseUrl,
      harness,
    });
  } finally {
    server.close();
  }

  console.log("ALL preview-bridge proofs passed!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
