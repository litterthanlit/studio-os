/**
 * Check the geometry and rendering conventions of the bespoke editor icon set.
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
 * 7. IconArtboardFrame, IconHandPalm and IconRuler are pinned: the whole <svg> element of each, attributes included, must
 *    match main's markup (PINNED_MARKUP). The hand's cap/join override is allowed only while its markup matches.
 * 8. EditorTransportBar.tsx passes no literal size= or strokeWidth= to an icon; dock icons get one size and one
 *    stroke from a shared constant.
 * 9. No `transform` inside an icon: rotated geometry falls off the 0.5 grid and blurs at 11px. Rules 6 and 9 also
 *    read `style={{...}}` objects; a non-static style, or any JSX spread other than createSvgProps(...), fails.
 * 10. Stroke length floor. Butt caps end a line exactly at its endpoint, where square caps added half the stroke
 *    (0.55) to each end, so the switch silently shortened every open line by about 1.1 units. INK_FLOOR pins each
 *    icon's stroked length (paths, stroked rects and circles; filled shapes excluded); the proof fails if an icon
 *    drops more than INK_TOLERANCE below it. Redrawing an icon on purpose means updating its entry, which shows
 *    up in review. `npx tsx scripts/editor-icons-proof.ts --print-ink` prints the current table.
 * 11. No zero-length stroked segment (`h0`, `v0`, a move then a draw to the same point, `h.01`): butt caps draw
 *    nothing there, so a "dot" silently disappears. Draw dots as small filled circles.
 * 12. Footprint: each icon's stroked geometry plus half the default stroke (0.55; butt ends, round joins) stays in
 *    the 1–13 box that main's set occupies. FOOTPRINT_TOLERANCE absorbs the 1.5-edge rects, which reach 0.95 on main.
 *    FOOTPRINT_ALLOWLIST names the two icons that already reached past it on main.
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
  "IconSketchBrush",
  "IconRuler",
  "IconCommentBubble",
  "IconInspectCode",
  "IconPrompt",
]);
/**
 * Whole <svg> element, whitespace-collapsed (`--print-pins [file]` prints it). Do not edit these to make the proof pass.
 * IconRuler: the original double arrow and end ticks.
 * IconHandPalm: origin/main's markup, byte for byte, round caps and joins included.
 * IconArtboardFrame: origin/main's markup minus its `strokeLinecap="butt"` override, which createSvgProps now sets
 * for every icon; the rendered SVG is identical to main's.
 */
const PINNED_MARKUP: Record<string, string> = {
  IconRuler:
    '<svg {...createSvgProps(size, strokeWidth, className)}><path d="M1.5 3v8M12.5 3v8M3 7h8M5.5 4.5 3 7l2.5 2.5M8.5 4.5 11 7 8.5 9.5" /></svg>',
  IconArtboardFrame:
    "<svg {...createSvgProps(size, strokeWidth, className)}><path d=\"M2 5.9V2.8A0.8 0.8 0 0 1 2.8 2H5.9\" /><path d=\"M8.1 2H11.2A0.8 0.8 0 0 1 12 2.8V5.9\" /><path d=\"M12 8.1V11.2A0.8 0.8 0 0 1 11.2 12H8.1\" /><path d=\"M5.9 12H2.8A0.8 0.8 0 0 1 2 11.2V8.1\" /></svg>",
  IconHandPalm:
    "<svg {...createSvgProps(size, strokeWidth, className)} strokeLinecap=\"round\" strokeLinejoin=\"round\"><path d=\"M4.6 7.8V3.4a0.95 0.95 0 0 1 1.9 0V6.5\" /><path d=\"M6.5 3.4V2.3a0.95 0.95 0 0 1 1.9 0V6.5\" /><path d=\"M8.4 3.1a0.95 0.95 0 0 1 1.9 0V6.9\" /><path d=\"M10.3 4.8a0.9 0.9 0 0 1 1.8 0V8.4a3.8 3.8 0 0 1-3.8 3.8H6.9a3.1 3.1 0 0 1-2.55-1.34L2.25 7.9a0.92 0.92 0 0 1 1.48-1.08L4.6 7.8\" /></svg>",
};
const STROKE_STYLE_ATTRS = new Set(["strokeLinecap", "strokeLinejoin"]);
/**
 * Icons allowed to override strokeLinecap / strokeLinejoin. Keep this list as short as it is.
 * IconHandPalm: user-approved exception; the main-branch hand, kept exactly as drawn with round caps and joins.
 */
const CAP_OVERRIDE_ALLOWLIST = new Set(["IconHandPalm"]);
const HALF_STROKE = 0.55;
const FOOTPRINT_BOX = { min: 1, max: 13 };
const FOOTPRINT_TOLERANCE = 0.05;
/**
 * Icons whose footprint already passed 1–13 on main, left as drawn:
 * IconSettings: the gear's teeth reach 0.5–13.5 (the user's Settings glyph, shared with the dashboard sidebars).
 * IconHandPalm: the main-branch hand; its round-capped fingertips reach about 0.8.
 */
const FOOTPRINT_ALLOWLIST = new Set(["IconSettings", "IconHandPalm"]);
const INK_TOLERANCE = 0.08;
/** Stroked length per icon, in 14-grid units. Lower an entry only when a redraw is meant to use less ink. */
const INK_FLOOR: Record<string, number> = {
  IconAlignStretch: 44.00,
  IconArtboardFrame: 29.82,
  IconBlend: 25.98,
  IconButtonCapsule: 38.00,
  IconChevronDown: 8.06,
  IconClip: 34.00,
  IconCommentBubble: 34.51,
  IconCursorArrow: 27.63,
  IconDesktopDevice: 43.62,
  IconDividerLine: 21.00,
  IconExport: 34.47,
  IconEye: 39.51,
  IconEyeOff: 41.24,
  IconFolder: 38.20,
  IconFrameBox: 40.00,
  IconGapColumn: 25.00,
  IconGapRow: 25.00,
  IconGrid4: 58.50,
  IconHandPalm: 50.00,
  IconImageHorizon: 50.72,
  IconInputField: 39.00,
  IconInspectCode: 29.61,
  IconKeyboard: 43.62,
  IconLetterSpacing: 32.86,
  IconLineHeight: 32.86,
  IconMinus: 9.00,
  IconMobileDevice: 36.62,
  IconMoonMinimal: 32.03,
  IconOpacity: 28.27,
  IconPadBottom: 29.00,
  IconPaddingSides: 28.00,
  IconPadHorizontal: 36.00,
  IconPadLeft: 29.00,
  IconPadRight: 29.00,
  IconPadTop: 29.00,
  IconPadVertical: 36.00,
  IconPanelLeft: 45.62,
  IconPanelRight: 45.62,
  IconPlus: 18.00,
  IconPrompt: 24.93,
  IconRadius: 16.06,
  IconRadiusCorners: 24.56,
  IconRatioLock: 29.04,
  IconRatioUnlink: 38.94,
  IconRedoArrow: 28.20,
  IconRotation: 23.96,
  IconRuler: 38.14,
  IconSearch: 27.80,
  IconSettings: 61.33,
  IconShare: 36.06,
  IconSketchBrush: 39.90,
  IconSpaceBetween: 40.00,
  IconStackH: 57.25,
  IconStackV: 57.25,
  IconSunMinimal: 30.49,
  IconSystemTheme: 34.55,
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
  IconVectorPen: 31.93,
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
  const inkByIcon = new Map<string, number>();
  const boxByIcon = new Map<string, Box>();
  const markup = iconMarkup(file);
  for (const [icon, pinned] of Object.entries(PINNED_MARKUP)) {
    const got = markup.get(icon);
    if (got !== pinned) fail(`${icon}: markup differs from main's pinned version; it stays exactly as drawn.\n      want ${pinned}\n      got  ${got ?? "(missing)"}`);
  }
  /** The cap/join exception holds only while the allowlisted icon is byte-for-byte main's drawing. */
  const capOverrideAllowed = (icon: string) => CAP_OVERRIDE_ALLOWLIST.has(icon) && markup.get(icon) === PINNED_MARKUP[icon];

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
        else if (icon.startsWith("Icon")) {
          const spread = a.expression;
          const isSvgProps = ts.isCallExpression(spread) && spread.expression.getText(file) === "createSvgProps";
          if (!isSvgProps) fail(`${icon}: <${tag}> spreads {...${spread.getText(file)}}; only createSvgProps(...) may be spread`);
        }
      }
      for (const [name, attr] of attrs) {
        const value = attr.initializer ? literalText(attr.initializer) : undefined;
        checkPaint(icon, `<${tag}>`, name, value);
        // 9. no transforms
        if (name === "transform" && icon.startsWith("Icon")) fail(`${icon}: <${tag}> uses transform; draw on the grid instead`);
        // 6. no per-icon cap or join override
        if (STROKE_STYLE_ATTRS.has(name) && !capOverrideAllowed(icon)) {
          fail(`${icon}: <${tag}> overrides "${name}"${value ? ` to "${value}"` : ""}; caps and joins come only from createSvgProps`);
        }
        // 6 + 9 through style={{...}}
        if (name === "style" && icon.startsWith("Icon")) {
          const expr = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
          if (!expr || !ts.isObjectLiteralExpression(expr)) {
            fail(`${icon}: <${tag}> style is not a static object literal`);
          } else {
            for (const prop of expr.properties) {
              const key = prop.name && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ? prop.name.text : undefined;
              const camel = key?.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
              if (!camel) fail(`${icon}: <${tag}> style has a computed or spread entry`);
              else if (camel === "transform") fail(`${icon}: <${tag}> sets style.transform; draw on the grid instead`);
              else if (STROKE_STYLE_ATTRS.has(camel) && !capOverrideAllowed(icon)) fail(`${icon}: <${tag}> sets style.${camel}; caps and joins come only from createSvgProps`);
            }
          }
        }
      }
      // 10-12. stroked length, zero-length segments, footprint
      if (icon.startsWith("Icon")) {
        const geo = geometryOf(tag, attrs);
        if (!geo) {
          fail(`${icon}: <${tag}> geometry could not be measured (dynamic or unparsable attribute)`);
        } else {
          inkByIcon.set(icon, (inkByIcon.get(icon) ?? 0) + geo.ink);
          if (geo.box) boxByIcon.set(icon, unionBox(boxByIcon.get(icon), geo.box));
          for (const seg of geo.zeroSegments) fail(`${icon}: <${tag}> has a zero-length stroked segment at ${seg}; butt caps draw nothing there (use a filled circle for a dot)`);
        }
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
  // 12. footprint
  const lo = FOOTPRINT_BOX.min - FOOTPRINT_TOLERANCE;
  const hi = FOOTPRINT_BOX.max + FOOTPRINT_TOLERANCE;
  for (const [icon, b] of boxByIcon) {
    if (FOOTPRINT_ALLOWLIST.has(icon)) continue;
    if (b.x0 < lo || b.y0 < lo || b.x1 > hi || b.y1 > hi) {
      const f = (v: number) => v.toFixed(2);
      fail(`${icon}: stroked footprint ${f(b.x0)},${f(b.y0)} – ${f(b.x1)},${f(b.y1)} leaves the ${FOOTPRINT_BOX.min}–${FOOTPRINT_BOX.max} box`);
    }
  }
  if (iconCount === 0) fail("no Icon* functions found in EditorIcons.tsx");
  return { iconCount, rectCount, inkByIcon, boxByIcon };
}

// ─── 10. stroke length ───────────────────────────────────────────────────────

type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

const PARAMS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const ZERO_LENGTH = 0.05;

type Box = { x0: number; y0: number; x1: number; y1: number };
type Subpath = { pts: Pt[]; closed: boolean };
type Geometry = { ink: number; box: Box | null; zeroSegments: string[] };

function unionBox(a: Box | undefined, b: Box): Box {
  if (!a) return b;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}
function boxOf(pts: Pt[]): Box | null {
  if (pts.length === 0) return null;
  return {
    x0: Math.min(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    x1: Math.max(...pts.map((p) => p.x)),
    y1: Math.max(...pts.map((p) => p.y)),
  };
}
const grow = (b: Box | null, by: number): Box | null => b && { x0: b.x0 - by, y0: b.y0 - by, x1: b.x1 + by, y1: b.y1 + by };

/** Points of a parametric curve at `steps` intervals, excluding t = 0. */
function samples(f: (t: number) => Pt, steps = 48): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= steps; i++) out.push(f(i / steps));
  return out;
}

/** Parse SVG path data into sampled subpaths. Null when the data cannot be parsed. */
function parsePath(d: string): { subpaths: Subpath[]; zeroSegments: string[] } | null {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/g) ?? [];
  let i = 0;
  let cmd = "";
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = { x: 0, y: 0 };
  let cubicCtrl: Pt | null = null;
  let quadCtrl: Pt | null = null;
  const subpaths: Subpath[] = [];
  const zeroSegments: string[] = [];
  let sub: Subpath | null = null;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    const startIdx = i;
    if (/[a-zA-Z]/.test(tokens[i])) {
      cmd = tokens[i++];
    } else if (cmd === "" || cmd.toUpperCase() === "Z") {
      // Stray number before any command or immediately after close-path Z/z.
      return null;
    }
    const up = cmd.toUpperCase();
    if (!(up in PARAMS)) return null;
    const paramCount = PARAMS[up];
    if (i + paramCount > tokens.length) return null;
    for (let k = 0; k < paramCount; k++) {
      if (/[a-zA-Z]/.test(tokens[i + k])) return null;
    }
    const rel = cmd !== up;
    const ox = rel ? cur.x : 0;
    const oy = rel ? cur.y : 0;
    const pt = (): Pt => ({ x: num() + ox, y: num() + oy });
    let next: Pt = cur;
    let nextCubicCtrl: Pt | null = null;
    let nextQuadCtrl: Pt | null = null;
    let drawn: Pt[] = [];
    switch (up) {
      case "M":
        next = pt();
        start = next;
        sub = { pts: [next], closed: false };
        subpaths.push(sub);
        cmd = rel ? "l" : "L";
        break;
      case "L":
        next = pt();
        drawn = [next];
        break;
      case "H":
        next = { x: num() + ox, y: cur.y };
        drawn = [next];
        break;
      case "V":
        next = { x: cur.x, y: num() + oy };
        drawn = [next];
        break;
      case "C":
      case "S": {
        const c1: Pt =
          up === "C"
            ? pt()
            : cubicCtrl
              ? { x: 2 * cur.x - cubicCtrl.x, y: 2 * cur.y - cubicCtrl.y }
              : cur;
        const c2 = pt();
        next = pt();
        const p0 = cur;
        const p3 = next;
        drawn = samples((t) => {
          const u = 1 - t;
          return {
            x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
            y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y,
          };
        });
        nextCubicCtrl = c2;
        break;
      }
      case "Q":
      case "T": {
        const c: Pt =
          up === "Q"
            ? pt()
            : quadCtrl
              ? { x: 2 * cur.x - quadCtrl.x, y: 2 * cur.y - quadCtrl.y }
              : cur;
        next = pt();
        const p0 = cur;
        const p2 = next;
        drawn = samples((t) => ({
          x: (1 - t) ** 2 * p0.x + 2 * (1 - t) * t * c.x + t * t * p2.x,
          y: (1 - t) ** 2 * p0.y + 2 * (1 - t) * t * c.y + t * t * p2.y,
        }));
        nextQuadCtrl = c;
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        num(); // x-axis rotation: always 0 in this set
        const large = num() === 1;
        const sweep = num() === 1;
        next = pt();
        drawn = arcSamples(cur, rx, ry, large, sweep, next);
        break;
      }
      case "Z":
        if (sub) sub.closed = true;
        if (dist(cur, start) > 0) drawn = [start];
        next = start;
        cmd = "";
        break;
    }
    if (i === startIdx) return null;
    if ([next.x, next.y].some(Number.isNaN)) return null;
    if (up !== "M" && up !== "Z") {
      const f = (v: number) => +v.toFixed(2);
      let len = 0;
      let prev = cur;
      for (const p of drawn) {
        len += dist(prev, p);
        prev = p;
      }
      if (len < ZERO_LENGTH) zeroSegments.push(`"${cmd}" from ${f(cur.x)},${f(cur.y)}`);
    }
    if (drawn.length) {
      if (!sub) return null;
      sub.pts.push(...drawn);
    }
    cubicCtrl = nextCubicCtrl;
    quadCtrl = nextQuadCtrl;
    cur = next;
  }
  return { subpaths, zeroSegments };
}

/** Sampled points of an SVG elliptical arc (endpoint parameterisation, SVG 1.1 F.6.5), x-axis rotation 0. */
function arcSamples(p0: Pt, rx: number, ry: number, large: boolean, sweep: boolean, p1: Pt): Pt[] {
  if (rx === 0 || ry === 0) return [p1];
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
  if (dist(p0, p1) === 0) return [];
  return samples((t) => ({ x: cx + rx * Math.cos(a0 + da * t), y: cy + ry * Math.sin(a0 + da * t) }));
}

/**
 * Bounding box of a stroked subpath: each segment widened by the half stroke along its normal (butt ends add
 * nothing along the line), plus a round-join disc at every interior vertex (every vertex when closed).
 */
function strokedBox(sub: Subpath): Box | null {
  const { pts, closed } = sub;
  const out: Pt[] = [];
  for (let j = 1; j < pts.length; j++) {
    const a = pts[j - 1];
    const b = pts[j];
    const len = dist(a, b);
    if (len === 0) continue;
    const nx = (-(b.y - a.y) / len) * HALF_STROKE;
    const ny = ((b.x - a.x) / len) * HALF_STROKE;
    out.push({ x: a.x + nx, y: a.y + ny }, { x: a.x - nx, y: a.y - ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny });
  }
  const joints = closed ? pts : pts.slice(1, -1);
  for (const v of joints) {
    out.push({ x: v.x - HALF_STROKE, y: v.y }, { x: v.x + HALF_STROKE, y: v.y }, { x: v.x, y: v.y - HALF_STROKE }, { x: v.x, y: v.y + HALF_STROKE });
  }
  return boxOf(out);
}

/** Stroked length, footprint and zero-length segments of one JSX element; null when it cannot be measured. */
function geometryOf(tag: string, attrs: Map<string, ts.JsxAttribute>): Geometry | null {
  const attr = (name: string) => literalText(attrs.get(name)?.initializer);
  const n = (name: string) => Number(attr(name) ?? 0);
  const stroked = attr("stroke") !== "none";
  switch (tag) {
    case "path": {
      const d = attr("d");
      const parsed = d === undefined ? null : parsePath(d);
      if (!parsed) return null;
      let ink = 0;
      let box: Box | null = null;
      for (const sub of parsed.subpaths) {
        for (let j = 1; j < sub.pts.length; j++) ink += dist(sub.pts[j - 1], sub.pts[j]);
        const b = stroked ? strokedBox(sub) : boxOf(sub.pts);
        if (b) box = unionBox(box ?? undefined, b);
      }
      return stroked
        ? { ink, box, zeroSegments: parsed.zeroSegments }
        : { ink: 0, box, zeroSegments: [] };
    }
    case "rect": {
      const rx = Math.min(n("rx"), n("width") / 2, n("height") / 2);
      const box = grow({ x0: n("x"), y0: n("y"), x1: n("x") + n("width"), y1: n("y") + n("height") }, stroked ? HALF_STROKE : 0);
      const ink = stroked ? 2 * (n("width") + n("height")) - 8 * rx + 2 * Math.PI * rx : 0;
      return { ink, box, zeroSegments: stroked && (n("width") === 0 || n("height") === 0) ? ["(zero-size rect)"] : [] };
    }
    case "circle": {
      const r = n("r") + (stroked ? HALF_STROKE : 0);
      const box = { x0: n("cx") - r, y0: n("cy") - r, x1: n("cx") + r, y1: n("cy") + r };
      return { ink: stroked ? 2 * Math.PI * n("r") : 0, box, zeroSegments: stroked && n("r") === 0 ? ["(zero-radius circle)"] : [] };
    }
    case "line": {
      const a = { x: n("x1"), y: n("y1") };
      const b = { x: n("x2"), y: n("y2") };
      const len = dist(a, b);
      return { ink: len, box: strokedBox({ pts: [a, b], closed: false }), zeroSegments: len < ZERO_LENGTH ? ["(zero-length line)"] : [] };
    }
    default:
      return { ink: 0, box: null, zeroSegments: [] };
  }
}

/** Whitespace-collapsed source of the <svg> element each Icon* function returns. */
function iconMarkup(file: ts.SourceFile): Map<string, string> {
  const out = new Map<string, string>();
  file.forEachChild(function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name && /^Icon[A-Z]/.test(node.name.text)) {
      const name = node.name.text;
      node.forEachChild(function find(child) {
        if (!out.has(name) && ts.isJsxElement(child)) out.set(name, normalizeMarkup(child.getText(file)));
        else child.forEachChild(find);
      });
    } else node.forEachChild(visit);
  });
  return out;
}
const normalizeMarkup = (text: string) => text.replace(/\s+/g, " ").replace(/>\s+</g, "><").trim();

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

if (process.argv.includes("--print-pins")) {
  const file = process.argv[process.argv.indexOf("--print-pins") + 1] ?? ICONS_FILE;
  const markup = iconMarkup(parse(file));
  console.log(JSON.stringify(Object.fromEntries(Object.keys(PINNED_MARKUP).map((name) => [name, markup.get(name)])), null, 2));
  process.exit(0);
}
const { iconCount, rectCount, inkByIcon } = checkIcons(parse(ICONS_FILE));
if (process.argv.includes("--print-ink")) {
  const rows = [...inkByIcon].sort(([a], [b]) => a.localeCompare(b)).map(([icon, ink]) => `  ${icon}: ${(Math.floor(ink * 100) / 100).toFixed(2)},`);
  console.log(`{\n${rows.join("\n")}\n}`);
  process.exit(0);
}
function selfCheckPathParser() {
  if (parsePath("M 2 2 L 10 10 Z 5") !== null) {
    fail("parsePath self-check: stray number after Z must be rejected");
  }
  if (parsePath("M 2 2 L 10 10 z 5") !== null) {
    fail("parsePath self-check: stray number after z must be rejected");
  }
  const smoothQuad = parsePath("M 2 10 Q 5 37 8 10 T 14 10");
  const smoothQuadBox = smoothQuad?.subpaths[0] ? boxOf(smoothQuad.subpaths[0].pts) : null;
  if (!smoothQuadBox || smoothQuadBox.y0 > -3.4) {
    fail(
      `parsePath self-check: smooth quadratic T curve must reflect prior Q control point (got y0=${smoothQuadBox?.y0?.toFixed(2) ?? "null"}, expected <= -3.4)`
    );
  }
}

selfCheckPathParser();
checkInk(inkByIcon);
checkDock(parse(DOCK_FILE));

if (failures.length > 0) {
  console.error(`editor-icons proof FAILED (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`editor-icons proof: ${iconCount} icons, ${rectCount} rects OK`);
