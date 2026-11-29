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
 *    so the set cannot split into two families again. CAP_OVERRIDE_ALLOWLIST names the one approved exception.
 * 7. IconArtboardFrame keeps the user's drawing: its path data is pinned.
 * 8. EditorTransportBar.tsx passes no literal size= or strokeWidth= to an icon; dock icons get one size and one
 *    stroke from a shared constant.
 * 9. No `transform` inside an icon: rotated geometry falls off the 0.5 grid and blurs at 11px.
 * 10. Stroke length floor. Butt caps end a line exactly at its endpoint, where square caps added half the stroke
 *    (0.55) to each end, so the switch silently shortened every open line by about 1.1 units. INK_FLOOR pins each
 *    icon's stroked length (paths, stroked rects and circles; filled shapes excluded); the proof fails if an icon
 *    drops more than INK_TOLERANCE below it. Redrawing an icon on purpose means updating its entry, which shows
 *    up in review. `npx tsx scripts/editor-icons-proof.ts --print-ink` prints the current table.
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
/**
 * Icons allowed to override strokeLinecap / strokeLinejoin. Keep this list as short as it is.
 * IconHandPalm: user-approved exception; the main-branch hand, kept exactly as drawn with round caps and joins.
 */
const CAP_OVERRIDE_ALLOWLIST = new Set(["IconHandPalm"]);
const INK_TOLERANCE = 0.08;
/** Stroked length per icon, in 14-grid units. Lower an entry only when a redraw is meant to use less ink. */
const INK_FLOOR: Record<string, number> = {
  IconAlignStretch: 44.00,
  IconArtboardFrame: 29.82,
  IconBlend: 25.98,
  IconButtonCapsule: 38.00,
  IconChevronDown: 8.06,
  IconClip: 34.00,
  IconCommentBubble: 36.14,
  IconCursorArrow: 27.63,
  IconDesktopDevice: 43.00,
  IconDividerLine: 21.00,
  IconExport: 34.47,
  IconEye: 39.51,
  IconEyeOff: 41.24,
  IconFlowColumn: 50.00,
  IconFlowGrid: 56.00,
  IconFlowRow: 50.00,
  IconFolder: 38.20,
  IconFrameBox: 40.00,
  IconGapColumn: 25.00,
  IconGapRow: 25.00,
  IconGrid4: 64.00,
  IconHandPalm: 50.00,
  IconHelp: 43.03,
  IconImageHorizon: 50.72,
  IconInputField: 39.00,
  IconInspectCode: 15.84,
  IconLetterSpacing: 32.86,
  IconLineHeight: 32.86,
  IconMinus: 9.00,
  IconMobileDevice: 34.00,
  IconMonitorMinimal: 44.50,
  IconMoonMinimal: 32.03,
  IconOpacity: 28.27,
  IconPadBottom: 29.00,
  IconPaddingSides: 28.00,
  IconPadHorizontal: 36.00,
  IconPadLeft: 29.00,
  IconPadRight: 29.00,
  IconPadTop: 29.00,
  IconPadVertical: 36.00,
  IconPanelLeft: 52.00,
  IconPanelRight: 52.00,
  IconPlus: 18.00,
  IconPrompt: 40.65,
  IconRadius: 16.06,
  IconRadiusCorners: 24.56,
  IconRatioLock: 29.04,
  IconRatioUnlink: 38.94,
  IconRedoArrow: 28.20,
  IconRotation: 23.96,
  IconRuler: 25.48,
  IconSearch: 27.80,
  IconSettings: 61.33,
  IconShare: 36.06,
  IconSpaceBetween: 40.00,
  IconStackH: 52.00,
  IconStackV: 58.00,
  IconSunMinimal: 30.49,
  IconTemplates: 50.00,
  IconTextAlignCenter: 26.00,
  IconTextAlignJustify: 30.00,
  IconTextAlignLeft: 26.00,
  IconTextAlignRight: 26.00,
  IconTextSerif: 26.31,
  IconTextVAlignBottom: 23.14,
  IconTextVAlignMiddle: 27.46,
  IconTextVAlignTop: 23.14,
  IconUndoArrow: 28.20,
  IconVectorPen: 26.15,
  IconWrap: 31.72,
};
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
  const inkByIcon = new Map<string, number>();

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
        // 9. no transforms
        if (name === "transform" && icon.startsWith("Icon")) fail(`${icon}: <${tag}> uses transform; draw on the grid instead`);
        // 6. no per-icon cap or join override
        if (STROKE_STYLE_ATTRS.has(name) && !CAP_OVERRIDE_ALLOWLIST.has(icon)) {
          fail(`${icon}: <${tag}> overrides "${name}"${value ? ` to "${value}"` : ""}; caps and joins come only from createSvgProps`);
        }
      }
      // 10. stroked length
      if (icon.startsWith("Icon")) {
        const ink = inkOf(tag, attrs);
        if (Number.isNaN(ink)) fail(`${icon}: <${tag}> geometry could not be measured (dynamic or unparsable attribute)`);
        else inkByIcon.set(icon, (inkByIcon.get(icon) ?? 0) + ink);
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
  return { iconCount, rectCount, inkByIcon };
}

// ─── 10. stroke length ───────────────────────────────────────────────────────

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/** Length of a polyline through sampled points of a parametric curve. */
function sampled(f: (t: number) => Pt, steps = 48): number {
  let len = 0;
  let prev = f(0);
  for (let i = 1; i <= steps; i++) {
    const cur = f(i / steps);
    len += dist(prev, cur);
    prev = cur;
  }
  return len;
}

/** SVG elliptical arc length (endpoint parameterisation, SVG 1.1 F.6.5), x-axis rotation 0. */
function arcLength(p0: Pt, rx: number, ry: number, large: boolean, sweep: boolean, p1: Pt): number {
  if (rx === 0 || ry === 0) return dist(p0, p1);
  const dx = (p0.x - p1.x) / 2;
  const dy = (p0.y - p1.y) / 2;
  const lambda = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * dy * dy - ry * ry * dx * dx;
  const den = rx * rx * dy * dy + ry * ry * dx * dx;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx = (k * rx * dy) / ry + (p0.x + p1.x) / 2;
  const cy = (-k * ry * dx) / rx + (p0.y + p1.y) / 2;
  const a0 = Math.atan2((p0.y - cy) / ry, (p0.x - cx) / rx);
  let da = Math.atan2((p1.y - cy) / ry, (p1.x - cx) / rx) - a0;
  if (sweep && da < 0) da += 2 * Math.PI;
  if (!sweep && da > 0) da -= 2 * Math.PI;
  return sampled((t) => ({ x: cx + rx * Math.cos(a0 + da * t), y: cy + ry * Math.sin(a0 + da * t) }));
}

const PARAMS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

/** Total stroked length of SVG path data. NaN when the data cannot be parsed. */
function pathLength(d: string): number {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/g) ?? [];
  let i = 0;
  let cmd = "";
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = { x: 0, y: 0 };
  let ctrl: Pt | null = null;
  let len = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const up = cmd.toUpperCase();
    if (!(up in PARAMS)) return NaN;
    const rel = cmd !== up;
    const ox = rel ? cur.x : 0;
    const oy = rel ? cur.y : 0;
    const pt = (): Pt => ({ x: num() + ox, y: num() + oy });
    let next: Pt = cur;
    let nextCtrl: Pt | null = null;
    switch (up) {
      case "M":
        next = pt();
        start = next;
        cmd = rel ? "l" : "L";
        break;
      case "L":
      case "T":
        next = pt();
        len += dist(cur, next);
        break;
      case "H":
        next = { x: num() + ox, y: cur.y };
        len += dist(cur, next);
        break;
      case "V":
        next = { x: cur.x, y: num() + oy };
        len += dist(cur, next);
        break;
      case "C":
      case "S": {
        const c1 = up === "C" ? pt() : ctrl ? { x: 2 * cur.x - ctrl.x, y: 2 * cur.y - ctrl.y } : cur;
        const c2 = pt();
        next = pt();
        const p0 = cur;
        const p3 = next;
        len += sampled((t) => {
          const u = 1 - t;
          return {
            x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
            y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
          };
        });
        nextCtrl = c2;
        break;
      }
      case "Q": {
        const c = pt();
        next = pt();
        const p0 = cur;
        const p2 = next;
        len += sampled((t) => ({
          x: (1 - t) ** 2 * p0.x + 2 * (1 - t) * t * c.x + t * t * p2.x,
          y: (1 - t) ** 2 * p0.y + 2 * (1 - t) * t * c.y + t * t * p2.y,
        }));
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        num(); // x-axis rotation: always 0 in this set
        const large = num() === 1;
        const sweep = num() === 1;
        next = pt();
        len += arcLength(cur, rx, ry, large, sweep, next);
        break;
      }
      case "Z":
        len += dist(cur, start);
        next = start;
        break;
    }
    if ([next.x, next.y].some(Number.isNaN)) return NaN;
    ctrl = nextCtrl;
    cur = next;
  }
  return len;
}

/** Stroked length of one JSX element; 0 for filled-only shapes, NaN when it cannot be measured. */
function inkOf(tag: string, attrs: Map<string, ts.JsxAttribute>): number {
  const attr = (name: string) => literalText(attrs.get(name)?.initializer);
  const n = (name: string) => Number(attr(name) ?? 0);
  if (attr("stroke") === "none") return 0;
  switch (tag) {
    case "path": {
      const d = attr("d");
      return d === undefined ? NaN : pathLength(d);
    }
    case "rect": {
      const rx = Math.min(n("rx"), n("width") / 2, n("height") / 2);
      return 2 * (n("width") + n("height")) - 8 * rx + 2 * Math.PI * rx;
    }
    case "circle":
      return 2 * Math.PI * n("r");
    case "line":
      return Math.hypot(n("x2") - n("x1"), n("y2") - n("y1"));
    default:
      return 0;
  }
}

function checkInk(inkByIcon: Map<string, number>) {
  for (const [icon, ink] of inkByIcon) {
    const floor = INK_FLOOR[icon];
    if (floor === undefined) {
      fail(`${icon}: no INK_FLOOR entry; add ${icon}: ${ink.toFixed(2)} (see --print-ink)`);
    } else if (ink < floor * (1 - INK_TOLERANCE)) {
      fail(`${icon}: stroked length ${ink.toFixed(2)} is ${(100 * (1 - ink / floor)).toFixed(0)}% under its floor ${floor}; line ends shrank (butt caps add no length)`);
    }
  }
  for (const icon of Object.keys(INK_FLOOR)) {
    if (!inkByIcon.has(icon)) fail(`INK_FLOOR lists ${icon}, which no longer exists`);
  }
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

const { iconCount, rectCount, inkByIcon } = checkIcons(parse(ICONS_FILE));
if (process.argv.includes("--print-ink")) {
  const rows = [...inkByIcon].sort(([a], [b]) => a.localeCompare(b)).map(([icon, ink]) => `  ${icon}: ${(Math.floor(ink * 100) / 100).toFixed(2)},`);
  console.log(`{\n${rows.join("\n")}\n}`);
  process.exit(0);
}
checkInk(inkByIcon);
checkDock(parse(DOCK_FILE));

if (failures.length > 0) {
  console.error(`editor-icons proof FAILED (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`editor-icons proof: ${iconCount} icons, ${rectCount} rects OK`);
