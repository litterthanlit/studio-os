import ts from "typescript";
import {
  ALL_EDITABLE_PROPS,
  DEFAULT_SOURCE_ATTRS,
  SAFE_ATTR_NAME_RE,
  isSafeRepoRelativePath,
  type SourceManifestEntry,
} from "./source-map";

export interface InstrumentJsxOptions {
  sourceAttr?: string;
  keyAttr?: string;
  dynamicHtmlAttr?: string;
}

export type InstrumentJsxSkipReason = "invalid-path" | "node-modules";

export interface InstrumentJsxResult {
  code: string;
  manifest: SourceManifestEntry[];
  skipped?: InstrumentJsxSkipReason;
}

const PASCAL_CASE_RE = /^[A-Z][A-Za-z0-9_]*$/;
const INTRINSIC_TAG_RE = /^[a-z][a-z0-9-]*$/;
const UNSAFE_IDENTIFIER_NAMES = new Set(["undefined", "NaN", "Infinity"]);
const NON_INSTRUMENTED_TAGS = new Set([
  "fragment",
  "script",
  "style",
  "meta",
  "link",
  "head",
  "html",
  "title",
  "base",
  "noscript",
]);
const HOC_WRAPPER_NAMES = new Set(["memo", "forwardRef"]);

interface PendingInsertion {
  pos: number;
  text: string;
}

interface MapContext {
  indexParamNames: Set<string>;
}

interface KeyScopeEntry {
  mapDepth: number;
  fnDepth: number;
  keyExprText: string | null;
}

function pickSafeAttr(candidate: string | undefined, fallback: string): string {
  return candidate && SAFE_ATTR_NAME_RE.test(candidate) ? candidate : fallback;
}

function normalizeAndValidateRepoPath(
  filePath: string,
): { ok: true; file: string } | { ok: false; reason: InstrumentJsxSkipReason } {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    return { ok: false, reason: "invalid-path" };
  }
  if (
    filePath.startsWith("/") ||
    filePath.startsWith("\\") ||
    /^[A-Za-z]:/.test(filePath) ||
    filePath.includes("\0")
  ) {
    return { ok: false, reason: "invalid-path" };
  }

  let normalized = filePath.replace(/\\/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  if (normalized.length === 0) {
    return { ok: false, reason: "invalid-path" };
  }

  const segments = normalized.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      return { ok: false, reason: "invalid-path" };
    }
  }
  if (segments.includes("node_modules")) {
    return { ok: false, reason: "node-modules" };
  }
  if (!isSafeRepoRelativePath(normalized)) {
    return { ok: false, reason: "invalid-path" };
  }
  return { ok: true, file: normalized };
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (true) {
    if (ts.isParenthesizedExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isAsExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isSatisfiesExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isNonNullExpression(cur)) {
      cur = cur.expression;
    } else if (ts.isTypeAssertionExpression(cur)) {
      cur = cur.expression;
    } else {
      return cur;
    }
  }
}

function collectBindingIdentifiers(
  name: ts.BindingName,
  out: Set<string>,
): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      collectBindingIdentifiers(element.name, out);
    }
  }
}

function isStringLikeExpression(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr);
  return (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped) ||
    ts.isTemplateExpression(unwrapped)
  );
}

/**
 * Checks whether a JSX `key` expression is pure, side-effect-free, and stable
 * across list reorders.
 *
 * Rejects:
 * - Any identifier bound as an enclosing `.map`/`.flatMap` 2nd index parameter
 * - Numeric literals and unary numeric expressions
 * - Any call/new/tagged-template/await expression (`Math.random()`, `Date.now()`, `crypto.randomUUID()`, etc.)
 * - Binary arithmetic (including `idx + 1`, `i * 2`, etc.)
 *
 * Accepts:
 * - Non-empty string literals / no-substitution template literals
 * - Safe identifiers and property-access chains (`item.id`, `tx.id`, `row.key`, `id`)
 * - Constant-string element access on a safe base (`item["id"]`)
 * - Template literals whose interpolations are ALL stable expressions
 */
export function isStableKeyExpression(
  expr: ts.Expression,
  indexParamNames: ReadonlySet<string>,
): boolean {
  const node = unwrapExpression(expr);

  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node)
  ) {
    return node.text.trim().length > 0;
  }

  if (ts.isIdentifier(node)) {
    if (indexParamNames.has(node.text)) return false;
    if (UNSAFE_IDENTIFIER_NAMES.has(node.text)) return false;
    return true;
  }

  if (ts.isPropertyAccessExpression(node)) {
    return isStableKeyExpression(node.expression, indexParamNames);
  }

  if (ts.isElementAccessExpression(node)) {
    const arg = unwrapExpression(node.argumentExpression);
    return (
      isStableKeyExpression(node.expression, indexParamNames) &&
      (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) &&
      arg.text.length > 0
    );
  }

  if (ts.isTemplateExpression(node)) {
    for (const span of node.templateSpans) {
      if (!isStableKeyExpression(span.expression, indexParamNames)) {
        return false;
      }
    }
    return true;
  }

  // Allow pure string concatenation (`"row-" + item.id`) only when at least one
  // side is string-like and both sides are individually stable.
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    return (
      (isStringLikeExpression(node.left) ||
        isStringLikeExpression(node.right)) &&
      isStableKeyExpression(node.left, indexParamNames) &&
      isStableKeyExpression(node.right, indexParamNames)
    );
  }

  // Fail closed on numeric literals, calls (`Math.random()`, `Date.now()`,
  // `crypto.randomUUID()`), arithmetic, conditionals, objects, arrays, etc.
  return false;
}

function getJsxAttributeName(attr: ts.JsxAttribute): string {
  if (ts.isIdentifier(attr.name)) return attr.name.text;
  return `${attr.name.namespace.text}:${attr.name.name.text}`;
}

const KEY_EXPR_PRINTER = ts.createPrinter({ removeComments: true });

function extractStableKeyText(
  keyAttr: ts.JsxAttribute,
  unstableIdentifiers: ReadonlySet<string>,
  sourceFile: ts.SourceFile,
): string | null {
  const init = keyAttr.initializer;
  if (!init) return null;

  if (ts.isStringLiteral(init)) {
    return init.text.trim().length > 0 ? JSON.stringify(init.text) : null;
  }

  if (ts.isJsxExpression(init) && init.expression) {
    if (!isStableKeyExpression(init.expression, unstableIdentifiers)) {
      return null;
    }
    const printed = KEY_EXPR_PRINTER.printNode(
      ts.EmitHint.Expression,
      init.expression,
      sourceFile,
    ).trim();
    if (printed.length === 0 || /[\r\n]/.test(printed)) {
      return null;
    }
    return printed;
  }

  return null;
}

function isFragmentTag(tagName: ts.JsxTagNameExpression): boolean {
  if (ts.isIdentifier(tagName)) {
    return tagName.text === "Fragment" || tagName.text.toLowerCase() === "fragment";
  }
  if (ts.isPropertyAccessExpression(tagName)) {
    return (
      tagName.name.text === "Fragment" ||
      tagName.name.text.toLowerCase() === "fragment"
    );
  }
  return false;
}

function isFunctionLikeOrHoc(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr);
  if (
    ts.isArrowFunction(unwrapped) ||
    ts.isFunctionExpression(unwrapped) ||
    ts.isClassExpression(unwrapped)
  ) {
    return true;
  }
  if (ts.isCallExpression(unwrapped)) {
    const callee = unwrapped.expression;
    const isHoc =
      (ts.isIdentifier(callee) && HOC_WRAPPER_NAMES.has(callee.text)) ||
      (ts.isPropertyAccessExpression(callee) &&
        HOC_WRAPPER_NAMES.has(callee.name.text));
    if (isHoc && unwrapped.arguments.length > 0) {
      return isFunctionLikeOrHoc(unwrapped.arguments[0]);
    }
  }
  return false;
}

function getMapCallback(
  node: ts.CallExpression,
): ts.ArrowFunction | ts.FunctionExpression | null {
  if (!ts.isPropertyAccessExpression(node.expression)) return null;
  const methodName = node.expression.name.text;
  if (methodName !== "map" && methodName !== "flatMap") return null;
  if (node.arguments.length === 0) return null;
  const firstArg = unwrapExpression(node.arguments[0]);
  if (ts.isArrowFunction(firstArg) || ts.isFunctionExpression(firstArg)) {
    return firstArg;
  }
  return null;
}

function pickScriptKind(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".jsx") || lower.endsWith(".js") || lower.endsWith(".mjs")) {
    return ts.ScriptKind.JSX;
  }
  return ts.ScriptKind.TSX;
}

/**
 * Build-time TSX/JSX AST source instrumentation and manifest emitter.
 *
 * Injects deterministic repo-relative `data-studio-source` attributes (and
 * pure stable `data-studio-key` attributes for `.map()`/`.flatMap()` lists)
 * onto intrinsic HTML/SVG host elements using reverse-offset splicing so
 * original formatting, comments, and line numbers are preserved 1:1.
 */
export function instrumentJsxSource(
  filePath: string,
  source: string,
  options: InstrumentJsxOptions = {},
): InstrumentJsxResult {
  const pathCheck = normalizeAndValidateRepoPath(filePath);
  if (!pathCheck.ok) {
    return {
      code: source,
      manifest: [],
      skipped: pathCheck.reason,
    };
  }

  const normalizedFile = pathCheck.file;
  const sourceAttr = pickSafeAttr(
    options.sourceAttr,
    DEFAULT_SOURCE_ATTRS.sourceAttr,
  );
  const keyAttr = pickSafeAttr(options.keyAttr, DEFAULT_SOURCE_ATTRS.keyAttr);
  const dynamicHtmlAttr = pickSafeAttr(
    options.dynamicHtmlAttr,
    "data-studio-dynamic-html",
  );

  const sourceFile = ts.createSourceFile(
    normalizedFile,
    source,
    ts.ScriptTarget.Latest,
    true,
    pickScriptKind(normalizedFile),
  );

  const insertions: PendingInsertion[] = [];
  const manifest: SourceManifestEntry[] = [];
  const componentStack: string[] = [];
  const mapStack: MapContext[] = [];
  const keyScopeStack: KeyScopeEntry[] = [];
  let fnDepth = 0;

  function currentComponentName(): string | null {
    return componentStack.length > 0
      ? componentStack[componentStack.length - 1]
      : null;
  }

  function currentUnstableIdentifiers(): Set<string> {
    const out = new Set<string>();
    for (const ctx of mapStack) {
      for (const name of ctx.indexParamNames) {
        out.add(name);
      }
    }
    return out;
  }

  function inheritedKeyForCurrentMap(): string | null {
    if (mapStack.length === 0 || keyScopeStack.length === 0) return null;
    const top = keyScopeStack[keyScopeStack.length - 1];
    if (top.mapDepth !== mapStack.length || top.fnDepth !== fnDepth) {
      return null;
    }
    return top.keyExprText;
  }

  function inspectOpeningOrSelfClosing(
    node: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  ): { hasOwnKey: boolean; resolvedOwnKey: string | null } {
    const tagName = node.tagName;
    const isFragment = isFragmentTag(tagName);
    const isIntrinsic =
      !isFragment &&
      ts.isIdentifier(tagName) &&
      INTRINSIC_TAG_RE.test(tagName.text) &&
      !NON_INSTRUMENTED_TAGS.has(tagName.text);

    let hasExistingSourceAttr = false;
    let hasExistingKeyAttr = false;
    let hasExistingDynamicAttr = false;
    let hasDangerouslySetInnerHTML = false;
    let keyAttribute: ts.JsxAttribute | null = null;

    for (const prop of node.attributes.properties) {
      if (!ts.isJsxAttribute(prop)) continue;
      const attrName = getJsxAttributeName(prop);
      if (attrName === sourceAttr) hasExistingSourceAttr = true;
      else if (attrName === keyAttr) hasExistingKeyAttr = true;
      else if (attrName === dynamicHtmlAttr) hasExistingDynamicAttr = true;
      else if (attrName === "dangerouslySetInnerHTML") {
        hasDangerouslySetInnerHTML = true;
      } else if (attrName === "key") {
        keyAttribute = prop;
      }
    }

    const inMap = mapStack.length > 0;
    const hasOwnKey = keyAttribute !== null;
    const resolvedOwnKey =
      inMap && keyAttribute
        ? extractStableKeyText(
            keyAttribute,
            currentUnstableIdentifiers(),
            sourceFile,
          )
        : null;

    const insertPos = node.typeArguments
      ? node.attributes.pos
      : tagName.getEnd();

    if (hasDangerouslySetInnerHTML) {
      if (isIntrinsic && !hasExistingDynamicAttr) {
        insertions.push({
          pos: insertPos,
          text: ` ${dynamicHtmlAttr}="true"`,
        });
      }
      return { hasOwnKey, resolvedOwnKey };
    }

    if (!isIntrinsic || hasExistingSourceAttr) {
      return { hasOwnKey, resolvedOwnKey };
    }

    const tagText = (tagName as ts.Identifier).text;
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    );
    const lineNum = line + 1;
    const colNum = character + 1;
    const sourceId = `${normalizedFile}:${lineNum}:${colNum}`;

    const effectiveKeyExpr =
      inMap && !hasExistingKeyAttr
        ? hasOwnKey
          ? resolvedOwnKey
          : inheritedKeyForCurrentMap()
        : null;

    let inserted = ` ${sourceAttr}=${JSON.stringify(sourceId)}`;
    if (effectiveKeyExpr !== null) {
      inserted += ` ${keyAttr}={((__k) => ((typeof __k === "string" && __k.length > 0) || (typeof __k === "number" && Number.isFinite(__k)) ? String(__k) : undefined))(${effectiveKeyExpr})}`;
    }

    insertions.push({
      pos: insertPos,
      text: inserted,
    });

    const compName = currentComponentName();
    manifest.push({
      sourceId,
      file: normalizedFile,
      line: lineNum,
      column: colNum,
      componentName: compName,
      label: compName ? `${compName} · ${tagText}` : tagText,
      kind: inMap ? "repeated" : "single",
      editableProps: ALL_EDITABLE_PROPS,
      repoRelative: true,
    });

    return { hasOwnKey, resolvedOwnKey };
  }

  function visit(node: ts.Node): void {
    // 1. Track PascalCase component declarations and function scope boundaries.
    if (ts.isFunctionDeclaration(node)) {
      const pushedComp = Boolean(
        node.name && PASCAL_CASE_RE.test(node.name.text),
      );
      if (pushedComp && node.name) componentStack.push(node.name.text);
      fnDepth += 1;
      ts.forEachChild(node, visit);
      fnDepth -= 1;
      if (pushedComp) componentStack.pop();
      return;
    }

    if (
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node)
    ) {
      fnDepth += 1;
      ts.forEachChild(node, visit);
      fnDepth -= 1;
      return;
    }

    if (
      (ts.isClassDeclaration(node) || ts.isClassExpression(node)) &&
      node.name &&
      PASCAL_CASE_RE.test(node.name.text)
    ) {
      componentStack.push(node.name.text);
      ts.forEachChild(node, visit);
      componentStack.pop();
      return;
    }

    if (ts.isVariableDeclaration(node)) {
      if (mapStack.length > 0) {
        const isConst = Boolean(
          node.parent &&
            ts.isVariableDeclarationList(node.parent) &&
            (node.parent.flags & ts.NodeFlags.Const) !== 0,
        );
        const unstable =
          !node.initializer ||
          !isConst ||
          !isStableKeyExpression(
            node.initializer,
            currentUnstableIdentifiers(),
          );
        if (unstable) {
          collectBindingIdentifiers(
            node.name,
            mapStack[mapStack.length - 1].indexParamNames,
          );
        }
      }
      const pushedComp = Boolean(
        ts.isIdentifier(node.name) &&
          PASCAL_CASE_RE.test(node.name.text) &&
          node.initializer &&
          isFunctionLikeOrHoc(node.initializer),
      );
      if (pushedComp && ts.isIdentifier(node.name)) {
        componentStack.push(node.name.text);
      }
      ts.forEachChild(node, visit);
      if (pushedComp) componentStack.pop();
      return;
    }

    // 2. Track `.map(...)` / `.flatMap(...)` callbacks and their 2nd index parameter.
    if (ts.isCallExpression(node)) {
      const callback = getMapCallback(node);
      if (callback) {
        // Visit receiver and any extra args outside the new map context.
        visit(node.expression);
        for (let i = 1; i < node.arguments.length; i += 1) {
          visit(node.arguments[i]);
        }

        const indexParamNames = new Set<string>();
        if (callback.parameters.length >= 2) {
          collectBindingIdentifiers(callback.parameters[1].name, indexParamNames);
        }

        mapStack.push({ indexParamNames });
        fnDepth += 1;
        // Visit parameter defaults (if any) and callback body inside the map context.
        for (const param of callback.parameters) {
          if (param.initializer) visit(param.initializer);
        }
        visit(callback.body);
        fnDepth -= 1;
        mapStack.pop();
        return;
      }
    }

    // 3. Visit JsxElement with scoped key propagation for repeated children.
    if (ts.isJsxElement(node)) {
      const { hasOwnKey, resolvedOwnKey } = inspectOpeningOrSelfClosing(
        node.openingElement,
      );
      // Visit opening element's attribute expressions (may contain nested JSX / maps).
      visit(node.openingElement.attributes);

      const pushedKeyScope = mapStack.length > 0 && hasOwnKey;
      if (pushedKeyScope) {
        keyScopeStack.push({
          mapDepth: mapStack.length,
          fnDepth,
          keyExprText: resolvedOwnKey,
        });
      }
      for (const child of node.children) {
        visit(child);
      }
      if (pushedKeyScope) {
        keyScopeStack.pop();
      }
      return;
    }

    // 4. Visit JsxSelfClosingElement.
    if (ts.isJsxSelfClosingElement(node)) {
      inspectOpeningOrSelfClosing(node);
      visit(node.attributes);
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  if (insertions.length === 0) {
    return { code: source, manifest };
  }

  // Deterministic reverse-offset string splicing preserves original line numbers and comments.
  insertions.sort((a, b) => b.pos - a.pos);
  let output = source;
  for (const ins of insertions) {
    output = output.slice(0, ins.pos) + ins.text + output.slice(ins.pos);
  }

  return { code: output, manifest };
}
