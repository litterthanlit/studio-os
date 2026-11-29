/**
 * Proof: the bespoke editor icon set follows the rules in CLAUDE.md "### Icons".
 *
 * Parses app/canvas-v1/components/EditorIcons.tsx with the TypeScript compiler API and checks:
 * 1. createSvgProps uses viewBox "0 0 14 14" and stroke "currentColor".
 * 2. No hard-coded colours: fill and stroke are only currentColor or none, and no colour literal appears in any attribute.
 * 3. Stroked <rect>s have rx absent, 0, or 0.8. The old rule ("stroked rects have no rx") came from the square-cap,
 *    sharp-corner set. IconArtboardFrame, which the user drew and which is now the reference, turns its corners on a
 *    0.8 radius, so 0.8 is the house corner radius. The nine dock glyphs must use it on any stroked rect.
 * 4. Filled <rect>s (fill="currentColor") have rx 0.3 (none today; the rule guards future additions).
 * 5. Icon signature defaults are size = 14 and strokeWidth = 1.1.
 * 6. createSvgProps sets strokeLinecap "butt" and strokeLinejoin "round" (the Frame's flat ends and soft turns;
 *    the old default was square caps), and no element inside an icon overrides strokeLinecap or strokeLinejoin,
 *    so the set cannot split into two families again.
 * 7. IconArtboardFrame keeps the user's drawing: its path data is pinned.
 * 8. EditorTransportBar.tsx passes no literal size= or strokeWidth= to an icon; dock icons get one size and one
 *    stroke from a shared constant.
 *
 * The 0.5 coordinate grid is deliberately not checked (some curves need finer values).
 *
 * Run: npm run proof:editor-icons
 */
import { readFileSync } from "node:fs";
import ts from "typescript";

const ICONS_FILE = "app/canvas-v1/components/EditorIcons.tsx";
const DOCK_FILE = "app/canvas-v1/components/EditorTransportBar.tsx";
const HOUSE_RADIUS = 0.8;
const DOCK_GLYPHS = new Set([
  "IconCursorArrow",
  "IconHandPalm",
  "IconArtboardFrame",
  "IconTextSerif",
  "IconVectorPen",
  "IconRuler",
  "IconCommentBubble",
  "IconInspectCode",
  "IconPrompt",
]);
/** The user's Frame glyph, the reference for the set. Do not edit these to make the proof pass. */
const FRAME_PATHS = [
  "M2 5.9V2.8A0.8 0.8 0 0 1 2.8 2H5.9",
  "M8.1 2H11.2A0.8 0.8 0 0 1 12 2.8V5.9",
  "M12 8.1V11.2A0.8 0.8 0 0 1 11.2 12H8.1",
  "M5.9 12H2.8A0.8 0.8 0 0 1 2 11.2V8.1",
];
const STROKE_STYLE_ATTRS = new Set(["strokeLinecap", "strokeLinejoin"]);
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
  const framePaths: string[] = [];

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
      // 6. shared cap and join
      const cap = literalText(stripAsConst(props.get("strokeLinecap")));
      if (cap !== "butt") fail(`createSvgProps: strokeLinecap is ${JSON.stringify(cap)}, expected "butt" (the Frame's flat line ends)`);
      const join = literalText(stripAsConst(props.get("strokeLinejoin")));
      if (join !== "round") fail(`createSvgProps: strokeLinejoin is ${JSON.stringify(join)}, expected "round"`);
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
        const expected: Record<string, string> = { size: "14", strokeWidth: "1.1" };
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
        // 6. no per-icon cap or join override
        if (STROKE_STYLE_ATTRS.has(name)) {
          fail(`${icon}: <${tag}> overrides "${name}"${value ? ` to "${value}"` : ""}; caps and joins come only from createSvgProps`);
        }
      }
      // 7. collect the Frame's path data
      if (icon === "IconArtboardFrame" && tag === "path") framePaths.push(literalText(attrs.get("d")?.initializer) ?? "(dynamic)");
      if (tag === "rect") {
        rectCount++;
        const fill = literalText(attrs.get("fill")?.initializer);
        const rxAttr = attrs.get("rx");
        const rx = rxAttr ? literalText(rxAttr.initializer) : undefined;
        if (rxAttr && rx === undefined) {
          fail(`${icon}: <rect> attribute "rx" is not a static literal`);
        } else if (fill === "currentColor") {
          if (rx === undefined || Number(rx) !== 0.3) fail(`${icon}: filled <rect> attribute "rx" is ${rx ?? "missing"}, expected 0.3`);
        } else if (DOCK_GLYPHS.has(icon)) {
          if (rx === undefined || Number(rx) !== HOUSE_RADIUS) fail(`${icon}: stroked <rect> attribute "rx" is ${rx ?? "missing"}, expected ${HOUSE_RADIUS} (the Frame's corner radius)`);
        } else if (rx !== undefined && Number(rx) !== 0 && Number(rx) !== HOUSE_RADIUS) {
          fail(`${icon}: stroked <rect> attribute "rx" is ${rx}, expected absent, 0 or ${HOUSE_RADIUS}`);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);

  if (!sawCreateSvgProps) fail("createSvgProps not found in EditorIcons.tsx");
  if (JSON.stringify(framePaths) !== JSON.stringify(FRAME_PATHS)) {
    fail(`IconArtboardFrame: path data changed; it is the reference glyph and stays as drawn.\n      got ${JSON.stringify(framePaths)}`);
  }
  if (iconCount === 0) fail("no Icon* functions found in EditorIcons.tsx");
  return { iconCount, rectCount };
}

/** `"butt" as const` → the string literal. */
function stripAsConst(node: ts.Expression | undefined): ts.Expression | undefined {
  while (node && (ts.isAsExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node;
}

/** 8. Dock icons take size and stroke from one shared constant, never per-call literals. */
function checkDock(file: ts.SourceFile) {
  let iconElements = 0;
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(file);
      for (const a of node.attributes.properties) {
        if (!ts.isJsxAttribute(a)) continue;
        const name = a.name.getText(file);
        if (name !== "size" && name !== "strokeWidth") continue;
        iconElements++;
        const init = a.initializer;
        const expr = init && ts.isJsxExpression(init) ? stripAsConst(init.expression) : init;
        const literal =
          !expr ||
          ts.isStringLiteralLike(expr) ||
          ts.isNumericLiteral(expr) ||
          (ts.isPrefixUnaryExpression(expr) && ts.isNumericLiteral(expr.operand));
        if (literal) {
          const { line } = file.getLineAndCharacterOfPosition(a.getStart(file));
          fail(`${DOCK_FILE}:${line + 1}: <${tag}> passes literal ${a.getText(file)}; use the shared dock icon size and stroke`);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  if (iconElements === 0) fail(`${DOCK_FILE}: no icon size/strokeWidth found; expected one shared DockIcon wrapper`);
}

const { iconCount, rectCount } = checkIcons(parse(ICONS_FILE));
checkDock(parse(DOCK_FILE));

if (failures.length > 0) {
  console.error(`editor-icons proof FAILED (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`editor-icons proof: ${iconCount} icons, ${rectCount} rects OK`);
