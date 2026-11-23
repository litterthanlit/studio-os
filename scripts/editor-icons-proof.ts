/**
 * Proof: the bespoke editor icon set follows the rules in CLAUDE.md "### Icons".
 *
 * Parses app/canvas-v1/components/EditorIcons.tsx with the TypeScript compiler API and checks:
 * 1. createSvgProps uses viewBox "0 0 14 14" and stroke "currentColor".
 * 2. No hard-coded colours: fill and stroke are only currentColor or none, and no colour literal appears in any attribute.
 * 3. Stroked <rect>s have no rx (or rx 0).
 * 4. Filled <rect>s (fill="currentColor") have rx 0.3.
 * 5. Icon signature defaults are size = 14 and strokeWidth = 1.3.
 * 6. The sidebars use IconSettings, not lucide-react's Settings.
 *
 * The 0.5 coordinate grid is deliberately not checked (some curves need finer values).
 *
 * Run: npm run proof:editor-icons
 */
import { readFileSync } from "node:fs";
import ts from "typescript";

const ICONS_FILE = "app/canvas-v1/components/EditorIcons.tsx";
const SIDEBAR_FILES = ["components/navigation/sidebar.tsx", "components/AppSidebar.tsx"];
const failures: string[] = [];
const fail = (message: string) => failures.push(message);

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/** Static text of a string literal, or of `{"..."}` / `{0.3}` JSX expressions; undefined when dynamic. */
function literalText(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
  if (ts.isJsxExpression(node)) return literalText(node.expression);
  return undefined;
}

const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklch|oklab|color)\(/i;
const PAINT_ATTRS = new Set(["fill", "stroke", "color", "stopColor", "floodColor", "lightingColor"]);
const ALLOWED_PAINT = new Set(["currentColor", "none"]);

/** Name of the exported icon function that contains `node`, or "(module)" outside one. */
function enclosingIcon(node: ts.Node): string {
  for (let cur: ts.Node | undefined = node; cur; cur = cur.parent) {
    if (ts.isFunctionDeclaration(cur) && cur.name) return cur.name.text;
  }
  return "(module)";
}

function checkPaint(icon: string, where: string, attr: string, value: string | undefined) {
  if (value === undefined) return;
  if (PAINT_ATTRS.has(attr) && !ALLOWED_PAINT.has(value)) {
    fail(`${icon}: ${where} attribute "${attr}" is "${value}"; only currentColor or none is allowed (no hard-coded colour)`);
  } else if (COLOUR_LITERAL.test(value)) {
    fail(`${icon}: ${where} attribute "${attr}" contains a colour literal "${value}"`);
  }
}

function checkIcons(file: ts.SourceFile) {
  let sawCreateSvgProps = false;
  let iconCount = 0;
  let rectCount = 0;

  const visit = (node: ts.Node) => {
    // 1. createSvgProps viewBox and default stroke
    if (ts.isFunctionDeclaration(node) && node.name?.text === "createSvgProps") {
      sawCreateSvgProps = true;
      const props = new Map<string, ts.Expression>();
      node.forEachChild(function find(child) {
        if (ts.isObjectLiteralExpression(child)) {
          for (const p of child.properties) {
            if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) props.set(p.name.text, p.initializer);
          }
        } else child.forEachChild(find);
      });
      const viewBox = literalText(props.get("viewBox"));
      if (viewBox !== "0 0 14 14") fail(`createSvgProps: attribute "viewBox" is ${JSON.stringify(viewBox)}, expected "0 0 14 14"`);
      const stroke = literalText(props.get("stroke"));
      if (stroke !== "currentColor") fail(`createSvgProps: attribute "stroke" is ${JSON.stringify(stroke)}, expected "currentColor"`);
      for (const attr of ["fill", "stroke"]) checkPaint("createSvgProps", "default", attr, literalText(props.get(attr)));
    }

    // 5. default size / strokeWidth in exported icon signatures
    if (ts.isFunctionDeclaration(node) && node.name && /^Icon[A-Z]/.test(node.name.text)) {
      iconCount++;
      const param = node.parameters[0];
      if (param && ts.isObjectBindingPattern(param.name)) {
        const defaults = new Map<string, string | undefined>();
        for (const el of param.name.elements) {
          const key = (el.propertyName ?? el.name).getText(file);
          defaults.set(key, literalText(el.initializer));
        }
        const expected: Record<string, string> = { size: "14", strokeWidth: "1.3" };
        for (const [attr, want] of Object.entries(expected)) {
          if (!defaults.has(attr)) continue;
          const got = defaults.get(attr);
          if (got === undefined || Number(got) !== Number(want)) fail(`${node.name.text}: default "${attr}" is ${got === undefined ? "not a literal" : got}, expected ${want}`);
        }
      }
    }

    // 2-4. JSX elements
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(file);
      const icon = enclosingIcon(node);
      const attrs = new Map<string, ts.JsxAttribute>();
      for (const a of node.attributes.properties) {
        if (ts.isJsxAttribute(a)) attrs.set(a.name.getText(file), a);
      }
      for (const [name, attr] of attrs) {
        const value = attr.initializer ? literalText(attr.initializer) : undefined;
        checkPaint(icon, `<${tag}>`, name, value);
      }
      if (tag === "rect") {
        rectCount++;
        const fill = literalText(attrs.get("fill")?.initializer);
        const rxAttr = attrs.get("rx");
        const rx = rxAttr ? literalText(rxAttr.initializer) : undefined;
        if (rxAttr && rx === undefined) {
          fail(`${icon}: <rect> attribute "rx" is not a static literal`);
        } else if (fill === "currentColor") {
          if (rx === undefined || Number(rx) !== 0.3) fail(`${icon}: filled <rect> attribute "rx" is ${rx ?? "missing"}, expected 0.3`);
        } else if (rx !== undefined && Number(rx) !== 0) {
          fail(`${icon}: stroked <rect> attribute "rx" is ${rx}, expected absent or 0`);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);

  if (!sawCreateSvgProps) fail("createSvgProps not found in EditorIcons.tsx");
  if (iconCount === 0) fail("no Icon* functions found in EditorIcons.tsx");
  return { iconCount, rectCount };
}

function checkSidebar(path: string) {
  const file = parse(path);
  for (const stmt of file.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.moduleSpecifier.text !== "lucide-react") continue;
    const bindings = stmt.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if ((el.propertyName ?? el.name).text === "Settings") fail(`${path}: imports Settings from lucide-react; use IconSettings from EditorIcons`);
      }
    }
  }
  const text = file.text;
  if (!/\bIconSettings\b/.test(text)) fail(`${path}: does not use IconSettings`);
}

const { iconCount, rectCount } = checkIcons(parse(ICONS_FILE));
for (const path of SIDEBAR_FILES) checkSidebar(path);

if (failures.length > 0) {
  console.error(`editor-icons proof FAILED (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`editor-icons proof: ${iconCount} icons, ${rectCount} rects, ${SIDEBAR_FILES.length} sidebars OK`);
