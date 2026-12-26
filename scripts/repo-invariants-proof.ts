/**
 * Executable proof gate for repository-wide architectural, CSS, Next.js Suspense,
 * judge-threshold, and ESLint plugin invariants (replaces unstructured prose rules).
 *
 * Run: npm run proof:repo-invariants
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Linter } from "eslint";
import GithubSlugger from "github-slugger";
import { marked, type Token } from "marked";
import ts from "typescript";
import studioOsPlugin, { TOKEN_RADII_PX } from "./eslint-plugin-studio-os.mjs";
import { designTokens } from "../lib/design/tokens";
import { TYPOGRAPHY_STYLE_FIELDS } from "../lib/canvas/design-node";
import {
  JUDGE_AGREEMENT_THRESHOLD,
  meetsJudgeAgreementThreshold,
  summarizeJudgeCalibration,
  type AgreementReport,
} from "../lib/verify/agreement";

const ROOT = path.resolve(__dirname, "..");

function walkFiles(dirRel: string, predicate: (relPath: string) => boolean): string[] {
  const absDir = path.join(ROOT, dirRel);
  if (!existsSync(absDir)) return [];
  const out: string[] = [];
  const visit = (curAbs: string, curRel: string) => {
    for (const entry of readdirSync(curAbs, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name === ".git") continue;
      const nextAbs = path.join(curAbs, entry.name);
      const nextRel = curRel ? `${curRel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        visit(nextAbs, nextRel);
      } else if (entry.isFile() && predicate(nextRel)) {
        out.push(nextRel);
      }
    }
  };
  visit(absDir, dirRel);
  return out.sort();
}

function readRel(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

const FROZEN_PAGENODE_FILES = new Set([
  "app/api/benchmark/score/route.ts",
  "app/api/canvas/compose/route.ts",
  "app/api/canvas/generate-component/route.ts",
  "app/canvas-v1/components/BreadcrumbBar.tsx",
  "app/canvas-v1/components/ComposeDocumentView.tsx",
  "app/canvas-v1/components/ContextMenu.tsx",
  "app/canvas-v1/components/ElementActionMenu.tsx",
  "app/canvas-v1/components/inspector/InspectorSkeleton.tsx",
  "app/canvas-v1/components/InspectorPanelV3.tsx",
  "app/canvas-v1/components/LayersPanelV3.tsx",
  "app/canvas-v1/components/PromptComposerV2.tsx",
  "app/canvas-v1/components/UnifiedCanvasView.tsx",
  "lib/canvas/archetype-bans.ts",
  "lib/canvas/canvas-reducer.ts",
  "lib/canvas/compose.ts",
  "lib/canvas/design-archetype-bans.ts",
  "lib/canvas/design-node-migration.ts",
  "lib/canvas/design-node.ts",
  "lib/canvas/directive-validator.ts",
  "lib/canvas/generate-design-core.ts",
  "lib/canvas/generate-site.ts",
  "lib/canvas/media-resolver.ts",
  "lib/canvas/migrate-responsive.ts",
  "lib/canvas/section-library.ts",
  "lib/canvas/taste-evaluator.ts",
  "lib/canvas/unified-canvas-state.ts",
]);

const FROZEN_COMPOSE_DOCUMENT_VIEW_FILES = new Set([
  "app/canvas-v1/components/CanvasArtboard.tsx",
  "app/canvas-v1/components/ComposeDocumentView.tsx",
  "app/canvas-v1/components/UnifiedCanvasView.tsx",
]);

const FROZEN_RAW_SITE_ID_FILES = new Set([
  "app/canvas-v1/components/PromptComposerV2.tsx",
  "lib/canvas/canvas-reducer.ts",
  "lib/taste/preferences.ts",
]);

const isCodeFile = (rel: string) => /\.(ts|tsx|js|jsx)$/.test(rel);

function testNextConfigInvariants() {
  const nextConfig = readRel("next.config.ts");
  assert.match(
    nextConfig,
    /transpilePackages\s*:\s*\[[^\]]*["']@react-pdf\/renderer["']/,
    "next.config.ts must include @react-pdf/renderer in transpilePackages",
  );
  assert.doesNotMatch(
    nextConfig,
    /ignoreBuildErrors\s*:\s*true/,
    "next.config.ts must not ignore TypeScript build errors",
  );
}

function testCssFontAndSurfaceBans() {
  const cssFiles = walkFiles("app", (rel) => rel.endsWith(".css"));
  for (const rel of cssFiles) {
    assert.doesNotMatch(readRel(rel), /@import\s+url\s*\(/i, `${rel} must not use @import url(...)`);
  }

  for (const dir of ["app", "components"]) {
    for (const rel of walkFiles(dir, isCodeFile)) {
      assert.ok(
        !readRel(rel).includes("Geist Mono"),
        `${rel} must not reference Geist Mono (IBM Plex Mono is the sole monospace family)`,
      );
    }
  }

  for (const dir of ["app", "components", "lib"]) {
    for (const rel of walkFiles(dir, isCodeFile)) {
      if (rel === "components/ui/dither-surface.tsx") continue;
      const src = readRel(rel);
      assert.ok(!src.includes("DitherSurface"), `${rel} must not reference DitherSurface`);
      assert.ok(!src.includes("halftone-divider"), `${rel} must not reference halftone-divider`);
    }
  }
}

function testFrozenLegacyAllowlists() {
  const codeFiles = [
    ...walkFiles("app", isCodeFile),
    ...walkFiles("lib", isCodeFile),
    ...walkFiles("components", isCodeFile),
  ];

  const pageNodeViolators: string[] = [];
  const composeViewViolators: string[] = [];
  for (const rel of codeFiles) {
    const src = readRel(rel);
    if (/\bPageNode\b/.test(src) && !FROZEN_PAGENODE_FILES.has(rel)) {
      pageNodeViolators.push(rel);
    }
    if (/\bComposeDocumentView\b/.test(src) && !FROZEN_COMPOSE_DOCUMENT_VIEW_FILES.has(rel)) {
      composeViewViolators.push(rel);
    }
  }
  assert.deepEqual(
    pageNodeViolators,
    [],
    `Do not add new PageNode references outside frozen legacy files: ${pageNodeViolators.join(", ")}`,
  );
  assert.deepEqual(
    composeViewViolators,
    [],
    `Do not add new ComposeDocumentView references outside frozen legacy files: ${composeViewViolators.join(", ")}`,
  );
}

function testResponsiveSyncHygiene() {
  const reducer = readRel("lib/canvas/canvas-reducer.ts");
  assert.match(reducer, /export function responsiveSyncArtboardIds\(/, "canvas-reducer.ts exports responsiveSyncArtboardIds");
  assert.match(reducer, /responsiveSyncArtboardIds\(/, "canvas-reducer.ts uses responsiveSyncArtboardIds");

  const codeFiles = [
    ...walkFiles("app", isCodeFile),
    ...walkFiles("lib", isCodeFile),
    ...walkFiles("components", isCodeFile),
  ];
  const rawSiteIdViolators: string[] = [];
  for (const rel of codeFiles) {
    if (readRel(rel).includes(".siteId ===") && !FROZEN_RAW_SITE_ID_FILES.has(rel)) {
      rawSiteIdViolators.push(rel);
    }
  }
  assert.deepEqual(
    rawSiteIdViolators,
    [],
    `Use responsiveSyncArtboardIds rather than raw .siteId === comparisons: ${rawSiteIdViolators.join(", ")}`,
  );
}

function testInspectorReadsResolvedStyle() {
  const inspector = readRel("app/canvas-v1/components/inspector/DesignNodeInspector.tsx");
  assert.match(inspector, /\bresolveEffectiveStyle\b/, "DesignNodeInspector imports resolveEffectiveStyle");
  assert.match(inspector, /resolveEffectiveStyle\([^)]*breakpoint/, "DesignNodeInspector resolves styles with breakpoint");
}

function getDefaultExportedFunctionName(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isExportAssignment(node) && !node.isExportEquals && ts.isIdentifier(node.expression)) {
      names.add(node.expression.text);
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const hasDefault = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (hasDefault) names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function enclosingFunctionIsDefaultExport(
  node: ts.Node,
  defaultNames: Set<string>,
): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isFunctionDeclaration(cur)) {
      const hasDefault = cur.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (hasDefault) return true;
      if (cur.name && defaultNames.has(cur.name.text)) return true;
      return false;
    }
    if (ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) {
      if (ts.isExportAssignment(cur.parent)) return true;
      if (
        ts.isVariableDeclaration(cur.parent) &&
        ts.isIdentifier(cur.parent.name) &&
        defaultNames.has(cur.parent.name.text)
      ) {
        return true;
      }
      return false;
    }
    cur = cur.parent;
  }
  return false;
}

function testUseSearchParamsSuspenseGuard() {
  const pages = walkFiles("app", (rel) => path.basename(rel) === "page.tsx");
  assert.ok(pages.length > 0, "expected app/**/page.tsx files");

  for (const rel of pages) {
    const src = readRel(rel);
    if (!src.includes("useSearchParams")) continue;
    const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const defaultNames = getDefaultExportedFunctionName(sf);
    const searchParamCalls: ts.CallExpression[] = [];
    let hasSuspenseElement = false;

    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "useSearchParams") {
        searchParamCalls.push(node);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf);
        if (tag === "Suspense" || tag === "React.Suspense") {
          hasSuspenseElement = true;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    if (searchParamCalls.length === 0) continue;
    assert.ok(hasSuspenseElement, `${rel} uses useSearchParams() without a <Suspense> boundary`);
    for (const call of searchParamCalls) {
      assert.equal(
        enclosingFunctionIsDefaultExport(call, defaultNames),
        false,
        `${rel} calls useSearchParams() directly in the default export; move it into a child wrapped in <Suspense>`,
      );
    }
  }
}

function testJudgeAgreementThresholdContract() {
  assert.deepEqual(JUDGE_AGREEMENT_THRESHOLD, {
    minDecisiveAgreement: 0.75,
    minKappa: 0.55,
    minPairs: 30,
    minCategoryAgreement: 0.6,
  });

  const passing: AgreementReport = {
    compared: 32,
    agreement: 0.81,
    kappa: 0.62,
    decisiveAgreement: 0.84,
    byCategory: {
      landing: { compared: 16, agreement: 0.8 },
      app: { compared: 16, agreement: 0.65 },
    },
    disagreements: [],
  };
  assert.deepEqual(meetsJudgeAgreementThreshold(passing), { passed: true, failures: [] });

  assert.equal(
    meetsJudgeAgreementThreshold({ ...passing, compared: 20 }).passed,
    false,
    "fails below minPairs",
  );
  assert.equal(
    meetsJudgeAgreementThreshold({ ...passing, decisiveAgreement: 0.74 }).passed,
    false,
    "fails below minDecisiveAgreement",
  );
  assert.equal(
    meetsJudgeAgreementThreshold({ ...passing, kappa: 0.54 }).passed,
    false,
    "fails below minKappa",
  );
  assert.equal(
    meetsJudgeAgreementThreshold({
      ...passing,
      byCategory: { ...passing.byCategory, app: { compared: 10, agreement: 0.59 } },
    }).passed,
    false,
    "fails below minCategoryAgreement",
  );

  const missingSummary = summarizeJudgeCalibration(null, "docs/proofs/judge-agreement.json");
  assert.equal(missingSummary.status, "uncalibrated");
  assert.ok(missingSummary.markdown.includes("**UNESTABLISHED**"));

  const passSummary = summarizeJudgeCalibration(passing, "docs/proofs/judge-agreement.json");
  assert.equal(passSummary.status, "passed");
  assert.ok(passSummary.gate.passed);
  assert.ok(passSummary.markdown.includes("**PASS**"));

  const tamperedFailSummary = summarizeJudgeCalibration(
    { ...passing, compared: 10, gate: { passed: true, failures: [] } },
    "docs/proofs/judge-agreement.json",
  );
  assert.equal(tamperedFailSummary.status, "failed");
  assert.equal(tamperedFailSummary.gate.passed, false);
  assert.ok(tamperedFailSummary.markdown.includes("**FAIL**"));
}

function testEslintPluginRules() {
  const linter = new Linter({ configType: "flat" });
  const verify = (ruleName: string, filename: string, code: string) =>
    linter.verify(
      code,
      [
        {
          files: ["**/*.{js,jsx,ts,tsx}"],
          languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            parserOptions: { ecmaFeatures: { jsx: true } },
          },
          plugins: { "studio-os": studioOsPlugin as unknown as Record<string, unknown> },
          rules: { [`studio-os/${ruleName}`]: "error" },
        },
      ],
      filename,
    );

  // 1. no-active-artboard-id
  assert.ok(verify("no-active-artboard-id", "app/foo.tsx", "const x = state.activeArtboardId;").length > 0);
  assert.equal(verify("no-active-artboard-id", "app/foo.tsx", "const x = state.activeItemId;").length, 0);

  // 2. no-banned-editor-classes and no-off-scale-radius. Matching on the message proves the
  // rule itself fired: an unregistered rule also yields a (definition-not-found) message.
  const messages = (ruleName: string, filename: string, code: string) =>
    verify(ruleName, filename, code)
      .filter((m) => m.ruleId === `studio-os/${ruleName}`)
      .map((m) => m.message);
  const jsx = (className: string) => `export const P = () => <div className="${className}" />;`;
  const radiusMessages = messages("no-banned-editor-classes", "app/canvas-v1/Panel.jsx", jsx("rounded-xl p-2"));
  assert.equal(radiusMessages.length, 1, "rounded-xl is flagged in canvas-v1");
  assert.match(radiusMessages[0], /rounded-panel/, "radius message names rounded-panel");
  assert.match(radiusMessages[0], /rounded-dialog/, "radius message names rounded-dialog");
  assert.match(radiusMessages[0], /lib\/design\/tokens\.ts/, "radius message points at the tokens source");
  const blurMessages = messages("no-banned-editor-classes", "app/canvas-v1/Panel.jsx", jsx("backdrop-blur-md"));
  assert.equal(blurMessages.length, 1, "raw backdrop-blur is flagged in canvas-v1");
  assert.match(blurMessages[0], /surface-float/, "blur message points at surface-float");
  assert.equal(verify("no-banned-editor-classes", "app/canvas-v1/Panel.jsx", jsx("rounded-[4px] p-2")).length, 0);
  assert.equal(verify("no-banned-editor-classes", "app/canvas-v1/Panel.jsx", jsx("rounded-panel surface-float")).length, 0);

  for (const className of ["text-[#A0A0A0]", "text-[#a0a0a0] mb-2", "hover:text-[#A0A0A0]"]) {
    const grey = messages("no-banned-editor-classes", "components/marketing-claude/Footer.tsx", jsx(className));
    assert.equal(grey.length, 1, `${className} is flagged in components/`);
    assert.match(grey[0], /text-text-muted/, "grey message names text-text-muted");
  }
  assert.equal(messages("no-banned-editor-classes", "app/page.tsx", jsx("text-[#A0A0A0]")).length, 1, "grey is flagged in app/");
  assert.equal(
    verify("no-banned-editor-classes", "components/Form.tsx", jsx("placeholder:text-[#A0A0A0] text-text-muted")).length,
    0,
    "placeholder:text-[#A0A0A0] stays allowed",
  );
  assert.equal(verify("no-banned-editor-classes", "lib/x.tsx", jsx("text-[#A0A0A0]")).length, 0, "lib/ is out of scope");

  for (const className of ["rounded-[3px]", "rounded-[7px] p-2", "rounded-bl-[3px]", "hover:rounded-[14px]"]) {
    const offScale = messages("no-off-scale-radius", "app/(dashboard)/Card.tsx", jsx(className));
    assert.equal(offScale.length, 1, `${className} is flagged as off-scale`);
    assert.match(offScale[0], /rounded-panel/, "off-scale message names the radius tokens");
  }
  for (const px of TOKEN_RADII_PX) {
    assert.equal(verify("no-off-scale-radius", "app/(dashboard)/Card.tsx", jsx(`rounded-[${px}px]`)).length, 0, `${px}px is on scale`);
  }
  assert.equal(verify("no-off-scale-radius", "components/marketing/Card.tsx", jsx("rounded-[3px]")).length, 0);

  // 3. no-direct-pagetree-access
  assert.ok(verify("no-direct-pagetree-access", "app/canvas-v1/NewComp.jsx", "const t = item.pageTree;").length > 0);
  assert.equal(verify("no-direct-pagetree-access", "app/canvas-v1/NewComp.jsx", "const t = getNodeTree(item);").length, 0);
  assert.equal(verify("no-direct-pagetree-access", "lib/canvas/canvas-reducer.ts", "const t = item.pageTree;").length, 0);

  // 4. push-history-before-mutation
  assert.ok(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "ADD_ITEM", item });',
    ).length > 0,
    "lone discrete ADD_ITEM without PUSH_HISTORY is flagged",
  );
  assert.ok(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'const onAdd = () => dispatch({ type: "ADD_ITEM", item });',
    ).length > 0,
    "arrow expression ADD_ITEM without PUSH_HISTORY is flagged",
  );
  assert.ok(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "UPDATE_ITEM" }); dispatch({ type: "PUSH_HISTORY" });',
    ).length > 0,
    "mutation before first PUSH_HISTORY is flagged",
  );
  assert.ok(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "UPDATE_ITEM" }); dispatch({ type: "ADD_ITEM" }); dispatch({ type: "PUSH_HISTORY" });',
    ).length > 0,
    "trailing second PUSH_HISTORY after edits is flagged",
  );
  assert.ok(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "UPDATE_ITEM" }); dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "SELECT_ITEM" });',
    ).length > 0,
    "trailing second PUSH_HISTORY followed only by non-mutating action is flagged",
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "UPDATE_ITEM" });',
    ).length,
    0,
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "UPDATE_ITEM" }); dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "ADD_ITEM" });',
    ).length,
    0,
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'if (!pushed) { dispatch({ type: "PUSH_HISTORY" }); pushed = true; } dispatch({ type: "ADD_ITEM" });',
    ).length,
    0,
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "PUSH_HISTORY" }); for (const id of ids) { dispatch({ type: "DUPLICATE_ITEM", itemId: id }); }',
    ).length,
    0,
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'function onSave(trimmed) { if (!trimmed) { dispatch({ type: "REMOVE_ITEM" }); return; } dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "UPDATE_ITEM" }); }',
    ).length,
    0,
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'const push = () => { dispatch({ type: "PUSH_HISTORY" }); };',
    ).length,
    0,
  );
  assert.equal(
    verify(
      "push-history-before-mutation",
      "app/canvas-v1/Bar.jsx",
      'dispatch({ type: "SET_SELECTION" }); dispatch({ type: "PUSH_HISTORY" }); dispatch({ type: "DELETE_NODE" });',
    ).length,
    0,
  );

  // 5. no-raw-req-json-in-agent-api
  assert.ok(verify("no-raw-req-json-in-agent-api", "app/api/agent/test/route.js", "const b = await request.json();").length > 0);
  assert.equal(
    verify("no-raw-req-json-in-agent-api", "app/api/agent/test/route.js", "const b = await readJsonBodyWithLimit(request);").length,
    0,
  );
}

function extractObjectLiteralKeys(src: string, filename: string, varName: string): Set<string> {
  const sf = ts.createSourceFile(filename, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const keys = new Set<string>();
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === varName &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
          keys.add(prop.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return keys;
}

function extractAccessedStylePropsInFunction(src: string, filename: string, fnName: string): Set<string> {
  const sf = ts.createSourceFile(filename, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const props = new Set<string>();
  const visitFnBody = (node: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "style"
    ) {
      props.add(node.name.text);
    }
    ts.forEachChild(node, visitFnBody);
  };
  const findFn = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === fnName && node.body) {
      visitFnBody(node.body);
      return;
    }
    ts.forEachChild(node, findFn);
  };
  findFn(sf);
  return props;
}

function importsAndCallsIdentifier(
  src: string,
  filename: string,
  ident: string,
  moduleSuffix: string,
): { imported: boolean; callCount: number } {
  const kind = filename.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filename, src, ts.ScriptTarget.Latest, true, kind);
  let imported = false;
  let callCount = 0;
  const visit = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.endsWith(moduleSuffix) &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const el of node.importClause.namedBindings.elements) {
        if (el.name.text === ident) imported = true;
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === ident) {
      callCount++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { imported, callCount };
}

function testInspectorCssAndTextBlockParity() {
  const cssToStyleRel = "lib/canvas/design-style-to-css.ts";
  const cssTabRel = "app/canvas-v1/components/inspector/CSSTab.tsx";
  const devPanelRel = "app/canvas-v1/components/inspector/InspectDevPanel.tsx";

  const cssToStyleKeys = extractAccessedStylePropsInFunction(
    readRel(cssToStyleRel),
    cssToStyleRel,
    "designStyleToCSS",
  );
  const devPanelStyleKeys = extractAccessedStylePropsInFunction(
    readRel(devPanelRel),
    devPanelRel,
    "buildCssDeclarations",
  );
  const cssTabKeys = extractObjectLiteralKeys(readRel(cssTabRel), cssTabRel, "STYLE_TO_CSS");

  assert.ok(cssToStyleKeys.size > 0, `${cssToStyleRel} designStyleToCSS must read style.* properties`);
  assert.ok(devPanelStyleKeys.size > 0, `${devPanelRel} buildCssDeclarations must read style.* properties`);
  assert.ok(cssTabKeys.size > 0, `${cssTabRel} must define STYLE_TO_CSS keys`);

  for (const key of TYPOGRAPHY_STYLE_FIELDS) {
    assert.ok(cssToStyleKeys.has(key), `${cssToStyleRel} designStyleToCSS must handle typography key "${key}"`);
    assert.ok(devPanelStyleKeys.has(key), `${devPanelRel} buildCssDeclarations must emit typography key "${key}"`);
  }
  for (const key of [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "fontStyle",
    "textDecoration",
  ] as const) {
    assert.ok(cssTabKeys.has(key), `${cssTabRel} STYLE_TO_CSS must map typography key "${key}"`);
  }

  const contentStyleSrc = readRel("lib/canvas/node-content-style.ts");
  assert.match(contentStyleSrc, /export function textBlockStyle\(/, "node-content-style.ts exports textBlockStyle");
  for (const token of ['display: "block"', "minHeight:", 'whiteSpace: "pre-wrap"', 'wordBreak: "break-word"']) {
    assert.ok(contentStyleSrc.includes(token), `textBlockStyle must preserve "${token}"`);
  }

  const canvasViewRel = "app/canvas-v1/components/ComposeDocumentViewV6.tsx";
  const htmlExportRel = "lib/canvas/design-node-to-html.ts";
  for (const targetRel of [canvasViewRel, htmlExportRel]) {
    const usage = importsAndCallsIdentifier(readRel(targetRel), targetRel, "textBlockStyle", "node-content-style");
    assert.ok(usage.imported, `${targetRel} must import textBlockStyle from node-content-style`);
    assert.ok(usage.callCount >= 1, `${targetRel} must call textBlockStyle() for canvas/HTML text block parity`);
  }
}

/** Skill settings at the top of a file are not Markdown. A parser would read them as a heading. */
function markdownTokens(markdown: string): Token[] {
  const tokens: Token[] = [];
  marked.walkTokens(marked.lexer(markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")), (token) => void tokens.push(token));
  return tokens;
}

/** GitHub leaves HTML tags and image descriptions out of an anchor. */
function plainText(tokens: Token[]): string {
  return tokens
    .filter((token) => token.type !== "html" && token.type !== "image")
    .map((token) => ("tokens" in token && token.tokens ? plainText(token.tokens) : "text" in token ? token.text : ""))
    .join("");
}

function headingAnchors(tokens: Token[]): Set<string> {
  const slugger = new GithubSlugger();
  return new Set(tokens.flatMap((token) => (token.type === "heading" ? [slugger.slug(plainText(token.tokens ?? []))] : [])));
}

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Local links, heading anchors and npm scripts in a guide that lead nowhere. */
function brokenReferences(rel: string, content: string, scripts: Record<string, string>): string[] {
  const broken: string[] = [];
  const tokens = markdownTokens(content);
  for (const token of tokens) {
    if (token.type !== "link" && token.type !== "image") continue;
    const href = token.href as string;
    if (!href || /^(?:https?|mailto):/i.test(href)) continue;
    const [, file, anchor] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(href)!;
    // GitHub reads a leading slash as the top of the repo.
    const target = file!.startsWith("/") ? path.join(ROOT, decoded(file!)) : path.resolve(ROOT, path.dirname(rel), decoded(file!));
    if (file && !existsSync(target)) broken.push(`link ${href}`);
    else if (anchor && (!file || target.endsWith(".md")) && !headingAnchors(file ? markdownTokens(readFileSync(target, "utf8")) : tokens).has(decoded(anchor))) {
      broken.push(`anchor ${href}`);
    }
  }
  // Commands count wherever they appear, code blocks included.
  for (const [, run, named] of content.matchAll(/\bnpm[ \t]+run(?:[ \t]+-[\w-]+(?:=[^\s`]+)?)*[ \t]+([\w:.-]+)|`((?:proof|test|smoke):[\w:.-]+)`/g)) {
    const script = (run ?? named)!.replace(/[.:]+$/, "");
    if (!Object.hasOwn(scripts, script)) broken.push(`script ${script}`);
  }
  return broken;
}

function testDocumentationLinks() {
  // CLAUDE.md only imports AGENTS.md. Point contributors directly to the shared guide.
  const obsoleteEntryPoints = ["SESSION.md", "CLAUDE.md", "docs/VERIFY.md", ".claude/skills/", "plans/"];
  const isMarkdown = (rel: string) => rel.endsWith(".md");
  const docFiles = [
    "README.md",
    "AGENTS.md",
    "DESIGN.md",
    "VISION.md",
    ...["docs", "extensions", "lib", "packages", "scripts"].flatMap((dir) => walkFiles(dir, isMarkdown)),
  ];
  const { scripts } = JSON.parse(readRel("package.json")) as { scripts: Record<string, string> };

  for (const rel of docFiles) {
    const content = readRel(rel);
    for (const staleRef of obsoleteEntryPoints) {
      assert.equal(
        content.includes(staleRef),
        false,
        `${rel} references an obsolete contributor entry point "${staleRef}"`,
      );
    }
    assert.deepEqual(brokenReferences(rel, content, scripts), [], `${rel} has references that lead nowhere`);
  }

  const cases: [markdown: string, broken: string[]][] = [
    ["[ok](../README.md) [ok](https://example.com/#x) [ok](mailto:hello@example.org)", []],
    ["[gone](moved.md)", ["link moved.md"]],
    ["![gone](moved.png)", ["link moved.png"]],
    ["[gone](htps://example.com/start)", ["link htps://example.com/start"]],
    ["[Setup][start]\n\n[start]: moved.md", ["link moved.md"]],
    ["[gone](../README.md(ghost))", ["link ../README.md(ghost)"]],
    ["[ok](/README.md) [ok](../app/(dashboard)/home/page.tsx) [ok](../README.md \"Title\")", []],
    ["`[title](example.md)`\n\n```md\n[Example](example.md)\n```", []],
    ["[ok](cloud-hosts.md#reproduce-locally) [gone](../README.md#moved)", ["anchor ../README.md#moved"]],
    ["# Play, then keep\n\n[ok](#play-then-keep)", []],
    ["## Setup ##\n\n[ok](#setup) [gone](#setup-)", ["anchor #setup-"]],
    ["  ## Start here\n\n[ok](#start-here)", []],
    ["Overview\n--------\n\n[ok](#overview)", []],
    ["## Use `npm` and [links](../README.md)\n\n[ok](#use-npm-and-links)", []],
    ["## Press <kbd>K</kbd>\n\n[ok](#press-k) [gone](#press-kbdkkbd)", ["anchor #press-kbdkkbd"]],
    ["## ![Logo](../README.md) Play\n\n[ok](#-play) [gone](#logo-play)", ["anchor #logo-play"]],
    ["## Café\n\n[ok](#caf%C3%A9) [gone](#caf%zz)", ["anchor #caf%zz"]],
    ["## Play\n## Play-1\n## Play\n\n[ok](#play-1) [ok](#play-2)", []],
    ["~~~md\n## Ghost\n~~~\n\n[gone](#ghost)", ["anchor #ghost"]],
    ["````md\n```\n## Ghost\n```\n````\n\n[gone](#ghost)", ["anchor #ghost"]],
    ["---\nname: skill\n---\n\n[gone](#name-skill)", ["anchor #name-skill"]],
    ["`npm run verify`, `npm run -s verify`, `npm run --silent verify` and `proof:onboarding`. Then npm run verify.", []],
    ["`npm run --loglevel=silent verify` and `npm run --loglevel=silent moved`", ["script moved"]],
    ["```sh\nnpm run proof:moved\n```", ["script proof:moved"]],
    ["npm   run moved, npm run verify.moved, `test:moved`", ["script moved", "script verify.moved", "script test:moved"]],
  ];
  for (const [markdown, broken] of cases) assert.deepEqual(brokenReferences("docs/example.md", markdown, scripts), broken, markdown);
}

function testCursorPluginBundle() {
  const pluginJson = JSON.parse(readRel("extensions/cursor/plugin.json")) as {
    name?: string;
    version?: string;
  };
  assert.equal(pluginJson.name, "studio-os");
  assert.equal(pluginJson.version, "0.1.0");

  const mcpJson = JSON.parse(readRel("extensions/cursor/mcp.json")) as {
    mcpServers?: Record<string, { type?: string; url?: string; headers?: Record<string, string> }>;
  };
  const server = mcpJson.mcpServers?.["studio-os"];
  assert.ok(server, "extensions/cursor/mcp.json defines studio-os server");
  assert.equal(server.type, "streamable-http");
  assert.equal(server.url, "https://studio-os.io/api/mcp");
  assert.deepEqual(server.headers, { Authorization: "Bearer ${STUDIO_OS_API_TOKEN}" });

  const cursorManifest = JSON.parse(readRel("extensions/cursor/.cursor-plugin/plugin.json")) as {
    name?: string;
    variables?: { properties?: Record<string, unknown>; required?: string[] };
  };
  assert.equal(cursorManifest.name, "studio-os");
  assert.ok(
    cursorManifest.variables?.properties?.STUDIO_OS_API_TOKEN,
    "extensions/cursor/.cursor-plugin/plugin.json declares STUDIO_OS_API_TOKEN variable",
  );
  assert.ok(
    cursorManifest.variables?.required?.includes("STUDIO_OS_API_TOKEN"),
    "extensions/cursor/.cursor-plugin/plugin.json requires STUDIO_OS_API_TOKEN",
  );

  assert.equal(
    existsSync(path.join(ROOT, "extensions/cursor/.cursor-plugin/marketplace.json")),
    false,
    "extensions/cursor/.cursor-plugin/marketplace.json must not exist",
  );
  const cursorReadme = readRel("extensions/cursor/README.md");
  assert.match(cursorReadme, /do\s+\*\*not\*\*\s+submit.*cursor\.com\/marketplace\/publish/i);

  const cursorFiles = walkFiles(
    "extensions/cursor",
    (rel) => !/\.(?:png|webp|jpg|jpeg)$/i.test(rel),
  );
  const secretTokenRe = /sos_live_[A-Za-z0-9]{16,}/;
  for (const rel of cursorFiles) {
    const body = readRel(rel);
    assert.equal(
      secretTokenRe.test(body),
      false,
      `${rel} must not contain a committed sos_live_ token`,
    );
  }
}

/** Top-level `selector { --name: value; }` declarations; nested blocks such as @media are skipped. */
function topLevelCustomProperties(css: string, selectors: string[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let headerStart = 0;
  let bodyStart = -1;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") {
      if (depth === 0) bodyStart = src.slice(headerStart, i).split(",").some((part) => selectors.includes(part.trim())) ? i + 1 : -1;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        if (bodyStart >= 0) {
          for (const m of src.slice(bodyStart, i).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
            found.set(m[1], [...(found.get(m[1]) ?? []), m[2].trim()]);
          }
        }
        headerStart = i + 1;
      }
    } else if (ch === ";" && depth === 0) {
      headerStart = i + 1;
    }
  }
  return found;
}

function cssVarTokens(
  node: unknown,
  path = "designTokens",
): { path: string; cssVar: string; value: string; dark?: string }[] {
  if (typeof node !== "object" || node === null) return [];
  const token = node as { cssVar?: unknown; value?: unknown; dark?: unknown };
  if (typeof token.cssVar === "string" && typeof token.value === "string") {
    return [{ path, cssVar: token.cssVar, value: token.value, dark: typeof token.dark === "string" ? token.dark : undefined }];
  }
  return Object.entries(node).flatMap(([key, child]) => cssVarTokens(child, `${path}.${key}`));
}

function testDesignTokensMatchCss() {
  const normalize = (value: string) => value.replace(/\s+/g, "").toLowerCase();
  const declared = topLevelCustomProperties(readRel("app/globals.css"), [
    ":root",
    'html[data-theme="light"]',
    "@theme inline",
  ]);
  const tokens = cssVarTokens(designTokens);
  assert.ok(tokens.length >= 20, `expected the token registry to expose CSS-backed tokens, got ${tokens.length}`);
  for (const { path, cssVar, value } of tokens) {
    const values = declared.get(cssVar) ?? [];
    assert.ok(values.length > 0, `${path} (${cssVar}) is not declared in app/globals.css light theme blocks`);
    for (const cssValue of values) {
      assert.equal(
        normalize(cssValue),
        normalize(value),
        `${path} is ${value} in lib/design/tokens.ts but ${cssVar} is ${cssValue} in app/globals.css`,
      );
    }
  }

  const darkDeclared = topLevelCustomProperties(readRel("app/globals.css"), ['[data-theme="dark"]']);
  const darkTokens = tokens.filter((token) => token.dark !== undefined);
  assert.ok(darkTokens.length >= 1, "expected dark token values in lib/design/tokens.ts");
  for (const { path, cssVar, dark } of darkTokens) {
    const values = darkDeclared.get(cssVar) ?? [];
    assert.ok(values.length > 0, `${path} (${cssVar}) has a dark value but is not declared in the dark theme block`);
    for (const cssValue of values) {
      assert.equal(
        normalize(cssValue),
        normalize(dark ?? ""),
        `${path} is ${dark} in dark in lib/design/tokens.ts but ${cssVar} is ${cssValue} in the dark theme block`,
      );
    }
  }

  for (const [label, selectors] of [
    ["light", [":root", 'html[data-theme="light"]']],
    ["dark", ['[data-theme="dark"]']],
  ] as const) {
    const blocks = topLevelCustomProperties(readRel("app/globals.css"), [...selectors]);
    assert.deepEqual(
      blocks.get("--destructive"),
      blocks.get("--error")?.map(() => "var(--error)"),
      `--destructive must alias --error in every ${label} block that declares --error`,
    );
  }

  const radiiPx = [...new Set([...Object.values(designTokens.radius), ...Object.values(designTokens.editor.radius)].map((token) => Number.parseFloat(token.value)))].sort(
    (a, b) => a - b,
  );
  assert.deepEqual(
    [...TOKEN_RADII_PX],
    radiiPx,
    "TOKEN_RADII_PX in scripts/eslint-plugin-studio-os.mjs must mirror designTokens.radius and designTokens.editor.radius",
  );
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function testDarkTextContrast() {
  const css = readRel("app/globals.css");
  const dark = topLevelCustomProperties(css, ['[data-theme="dark"]', 'html[data-theme="dark"] .app-shell', '.editor-shell[data-editor-theme="dark"]']);
  const hex = (name: string) => (dark.get(name) ?? []).filter((v) => /^#[0-9a-f]{6}$/i.test(v.trim()));
  const backgrounds = [...dark.keys()]
    .filter((name) => /^--(bg-|surface|card-bg|topbar-bg|sidebar-bg|inspector-(bg|surface|control-bg)|canvas-workspace$)/.test(name))
    .flatMap(hex);
  assert.ok(backgrounds.length >= 10, `expected dark backgrounds in globals.css, got ${backgrounds.length}`);
  assert.ok(backgrounds.includes("#161619"), "dark contrast check must cover the shared workspace block used by the dashboard shell");
  for (const name of ["--text-muted", "--text-tertiary", "--section-label", "--warning", "--error", "--success", "--accent-text"]) {
    for (const fg of hex(name)) {
      for (const bg of backgrounds) {
        const ratio = contrastRatio(fg.trim(), bg.trim());
        assert.ok(ratio >= 4.5, `dark ${name} ${fg} is ${ratio.toFixed(2)}:1 on ${bg}; DESIGN.md requires 4.5:1`);
      }
    }
  }

  // Light editor inside a dark dashboard must declare its own light surface tokens so dialogs never inherit dark fills.
  const lightEditor = topLevelCustomProperties(css, ['.editor-shell[data-editor-theme="light"]']);
  const lightOverlayBg = (lightEditor.get("--surface-overlay-bg") ?? []).at(-1)?.trim();
  const lightTextPrimary = (lightEditor.get("--text-primary") ?? []).at(-1)?.trim();
  assert.ok(lightOverlayBg && /^#[0-9a-f]{6}$/i.test(lightOverlayBg), "light editor must declare --surface-overlay-bg");
  assert.ok((lightEditor.get("--surface-float-bg") ?? []).length > 0, "light editor must declare --surface-float-bg");
  assert.ok(lightTextPrimary && /^#[0-9a-f]{6}$/i.test(lightTextPrimary), "light editor must declare --text-primary");
  const lightOverlayRatio = contrastRatio(lightTextPrimary, lightOverlayBg);
  assert.ok(
    lightOverlayRatio >= 4.5,
    `light editor --text-primary ${lightTextPrimary} on --surface-overlay-bg ${lightOverlayBg} is ${lightOverlayRatio.toFixed(2)}:1; requires >= 4.5:1`,
  );

  // Onboarding text links must use text-accent-text (not low-contrast dark-mode text-accent).
  const repoPickerSrc = readRel("components/new-project/RepoPicker.tsx");
  assert.ok(repoPickerSrc.includes("text-accent-text"), "RepoPicker uses text-accent-text for dark-safe contrast");
  assert.ok(!repoPickerSrc.includes("text-accent-hover"), "RepoPicker avoids dark-failing text-accent-hover");
}

function testShellTextContrast() {
  const { shell, status } = designTokens;
  const themes = [
    { label: "light", pick: (t: { value: string }) => t.value, accent: status.brand.value },
    { label: "dark", pick: (t: { value: string; dark: string }) => t.dark, accent: "#ACB5FF" },
  ] as const;
  for (const { label, pick, accent } of themes) {
    const surfaces = [shell.page, shell.surface, shell.input, shell.hover].map((token) => pick(token as never));
    for (const [name, fg] of [
      ["text", pick(shell.text as never)],
      ["textSecondary", pick(shell.textSecondary as never)],
      ["accent text", accent],
    ] as const) {
      for (const bg of surfaces) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `${label} shell ${name} ${fg} is ${ratio.toFixed(2)}:1 on ${bg}; DESIGN.md requires 4.5:1`);
      }
    }
  }
  const darkAccent = (topLevelCustomProperties(readRel("app/globals.css"), ['[data-theme="dark"]']).get("--accent-text") ?? []).at(-1);
  assert.equal(darkAccent?.trim().toUpperCase(), "#ACB5FF", "shell contrast check assumes the dark --accent-text");
  assert.ok(
    contrastRatio(shell.textDisabled.value, shell.surface.value) < 4.5,
    "textDisabled is for inactive items only; if it passes 4.5:1, fold it into textSecondary",
  );
}

function testEditorSplitTokens() {
  const css = readRel("app/globals.css");
  const { editor } = designTokens;
  const norm = (v: string) => v.replace(/\s+/g, "").toLowerCase();
  const themes = [
    { label: "light", selector: '.editor-shell[data-editor-theme="light"]', pick: (t: { value: string }) => t.value, accent: designTokens.status.brand.value },
    { label: "dark", selector: '.editor-shell[data-editor-theme="dark"]', pick: (t: { value: string; dark: string }) => t.dark, accent: "#ACB5FF" },
  ] as const;
  for (const { label, selector, pick, accent } of themes) {
    const declared = topLevelCustomProperties(css, [selector]);
    for (const { path, cssVar, value, dark } of cssVarTokens(editor, "editor")) {
      const want = label === "light" ? value : (dark ?? value);
      assert.ok(
        (declared.get(cssVar) ?? []).some((v) => norm(v) === norm(want)),
        `${path} (${cssVar}) must be ${want} on ${selector}; app/globals.css disagrees with lib/design/tokens.ts`,
      );
    }
    const surfaces = [editor.panel, editor.group, editor.field].map((t) => pick(t as never));
    for (const [name, fg] of [
      ["text", pick(editor.text as never)],
      ["textSecondary", pick(editor.textSecondary as never)],
      ["textMuted", pick(editor.textMuted as never)],
      ["accent text", accent],
    ] as const) {
      for (const bg of [...surfaces, ...(name === "textMuted" ? [pick(editor.canvas as never)] : [])]) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(ratio >= 4.5, `${label} editor ${name} ${fg} is ${ratio.toFixed(2)}:1 on ${bg}; requires 4.5:1`);
      }
    }
    const inkRatio = contrastRatio(pick(editor.inkText as never), pick(editor.ink as never));
    assert.ok(inkRatio >= 4.5, `${label} editor ink button text is ${inkRatio.toFixed(2)}:1; requires 4.5:1`);
    const iconRatio = contrastRatio(pick(editor.icon as never), pick(editor.panel as never));
    assert.ok(iconRatio >= 3, `${label} editor icon is ${iconRatio.toFixed(2)}:1 on the panel; requires 3:1`);
  }
}

function main() {
  testNextConfigInvariants();
  testCssFontAndSurfaceBans();
  testFrozenLegacyAllowlists();
  testResponsiveSyncHygiene();
  testInspectorReadsResolvedStyle();
  testUseSearchParamsSuspenseGuard();
  testJudgeAgreementThresholdContract();
  testEslintPluginRules();
  testInspectorCssAndTextBlockParity();
  testDocumentationLinks();
  testCursorPluginBundle();
  testDesignTokensMatchCss();
  testDarkTextContrast();
  testShellTextContrast();
  testEditorSplitTokens();
  console.log("proof:repo-invariants passed (15/15)");
}

main();
