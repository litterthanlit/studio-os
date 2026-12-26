import { posix } from "node:path";
import { parse, type ParserPlugin } from "@babel/parser";
import { isClock, isShader, readShader } from "./glsl";
import type { Call, Cell, Constant } from "./types";

// Rewrites a source file so every number and color in it can change while the app runs. The file on disk is
// never touched. Line numbers stay the same, so errors in the browser still point at the builder's own lines.

/** `slot` hands out places in the page. The rest say how much to make changeable: leave them out for everything. */
export type Plan = {
  slot(kind: "cell" | "call", id: string): number;
  cells?: Set<string>;
  owners?: Set<string>;
  calls?: Set<string>;
  /** The cells behind each constant, `file#NAME`, so an object made from one can follow it across files. */
  behind?: (key: string) => string[];
};
export type Lifted = { code: string; cells: Cell[]; calls: Call[]; constants: Constant[] };

type Node = { type: string; start: number; end: number; [key: string]: unknown };
type Swap = { start: number; end: number; text: string };
type Wrap = { start: number; end: number; before: string; after: string };

// Names in the lifted code that no app has. GLSL keeps two underscores in a row for itself, so there it is `studio_s1`.
const [S, V, C, SITES] = ["__studioS", "__studioV", "__studioC", "__studioSites"];
// A file can also run where the page's part of Studio is not, such as in a worker. There it reads what the code says.
const ELSEWHERE = "((v, c) => ({ v, c, add(all) { for (const [s, x] of all) (typeof x === 'string' ? c : v)[s] = x; }, again() {}, last() {}, own: (o) => o, made: (o) => o, put: (o, k, x) => (o[k] = x), field: (o, x) => x, t: (s, x) => x }))({}, {})";

export const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ObjectMethod", "ClassMethod", "ClassPrivateMethod"]);
// Numbers here count or address something. Moving them breaks the app instead of changing how it looks.
const COUNTED = /^(?:toFixed|toPrecision|toString|padStart|padEnd|slice|splice|charCodeAt|charAt|at|substring|setTimeout|setInterval|parseInt|pow|setAttribute|setPixelRatio)$/;

export function liftScript(source: string, file: string, plan: Plan): Lifted {
  const atLine = lineReader(source);
  const tree = parse(source, { sourceType: "module", plugins: syntaxOf(file), errorRecovery: false }) as unknown as { program: Node; comments: Node[] };
  const cells: Cell[] = [];
  const calls: Call[] = [];
  const swaps: Swap[] = [];
  const wraps: Wrap[] = [];
  const sites: string[] = [];
  const seen = new Map<string, number>();
  const slots = new Map<Node, number>();
  const clocks = new Map<Node, number[]>();
  const settled = moduleNames(tree.program);
  const loose = new Set<string>();

  const add = (at: { start: number; end: number }, value: number | string, kind: Cell["kind"], lang: Cell["lang"], name: string, inside: string, clock?: string, spacing = tight(source, at)) => {
    const key = [inside, name].filter(Boolean).join(".") || "value";
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    const id = `${file}#${key}${nth > 1 ? `.${nth}` : ""}`;
    if (plan.cells && !plan.cells.has(id)) return;
    const slot = plan.slot("cell", id);
    cells.push({ id, slot, file, ...at, ...spacing, text: source.slice(at.start, at.end), value, kind, lang, ...atLine(at.start), name, inside, ...(clock ? { clock } : {}) });
    return slot;
  };

  const turned = turnedNames(tree.program);
  const keys = keysIn(tree.program, file);
  const makers = makersIn(tree.program);

  walk(tree.program, [], (node, path) => {
    const parent = path.at(-1);
    if (node.type === "TemplateLiteral" || (node.type === "StringLiteral" && String(node.value).includes("\n"))) {
      // Lex GLSL whitespace, keeping every offset in the original JS literal.
      // In particular, the n of an escaped newline must never eat the leading
      // zero of 0.5 or extend a line comment. Skip ambiguous escapes entirely.
      const raw = source.slice(node.start, node.end);
      const text = raw.replace(/\\[nrtvf]/g, escape => escape === "\\n" || escape === "\\r" ? " \n" : "  ");
      if (!isShader(text) && !(node.leadingComments as Node[] | undefined)?.some((c) => /glsl/i.test(String(c.value)))) return;
      if (/\\(?![nrtvf])/.test(raw)) return false;
      const { found, phases } = readShader(text);
      const inside = shaderName(path);
      for (const f of found) {
        const at = { start: node.start + f.start, end: node.start + f.end };
        const clock = phases.find((p) => p.numbers.includes(f.at))?.clock;
        const literal = source.slice(at.start, at.end);
        if (!/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[fF]?$/.test(literal)) continue;
        const slot = add(at, Number.parseFloat(literal), "number", "glsl", f.name, [inside, f.inside === "main" ? "" : f.inside].filter(Boolean).join("."), clock, tight(text, f));
        if (slot !== undefined) swaps.push({ ...at, text: `studio_s${slot}` });
      }
      return false;
    }
    // `-0.5` is one number, so a control can carry it through zero.
    const minus = node.type === "UnaryExpression" && node.operator === "-" && (node.argument as Node).type === "NumericLiteral";
    const color = (node.type === "StringLiteral" && HEX.test(String(node.value))) || (node.type === "NumericLiteral" && /^0x[0-9a-f]{5,6}$/i.test(source.slice(node.start, node.end)));
    if (!color && !minus && node.type !== "NumericLiteral") return;
    if (!parent || !isValue(node, parent, path, color)) return minus ? false : undefined;
    const near = nameOf(node, path);
    const clock = color ? undefined : (clockOf(node, path) ?? turned(near.name));
    const slot = add({ start: node.start, end: node.end }, minus ? -Number((node.argument as Node).value) : (node.value as number | string), color ? "color" : "number", "js", near.name, near.inside, clock && lastName(clock));
    if (slot === undefined) return minus ? false : undefined;
    if (clock) clocks.set(clock, [...(clocks.get(clock) ?? []), slot]);
    slots.set(node, slot);
    swaps.push({ start: node.start, end: node.end, text: node.type === "StringLiteral" ? `${C}[${slot}]` : `${V}[${slot}]` });
    if (minus) return false;
  });

  const heldIn = (node: Node) => {
    const held: number[] = [];
    walk(node, [], (n) => (slots.has(n) ? void held.push(slots.get(n)!) : undefined));
    for (const key of usedIn(node, keys)) for (const id of plan.behind?.(key) ?? []) if (!plan.cells || plan.cells.has(id)) held.push(plan.slot("cell", id));
    return [...new Set(held)];
  };
  const written = (node: Node) => oneLine(apply(source.slice(node.start, node.end), swaps.filter((s) => s.start >= node.start && s.end <= node.end).map((s) => ({ ...s, start: s.start - node.start, end: s.end - node.start })), []));
  const owned = plan.owners && new Set([...plan.owners].map((id) => plan.slot("cell", id)));
  const site = (held: number[]) => {
    if (owned && !held.some((s) => owned.has(s))) return;
    sites.push(JSON.stringify(held));
    return sites.length - 1;
  };

  walk(tree.program, [], (node, path) => {
    const parent = path.at(-1);
    // `const DEEP = 0.34` is read once and then used everywhere, in this file and in files that import it.
    if (node.type === "VariableDeclaration" && node.kind === "const" && (parent?.type === "Program" || parent?.type === "ExportNamedDeclaration")) {
      const again = (node.declarations as Node[]).filter((d) => (d.id as Node).type === "Identifier" && d.init && pure(d.init as Node, settled) && heldIn(d.init as Node).length > 0);
      if (again.length === 0) return;
      const end = parent.type === "Program" ? node.end : parent.end;
      swaps.push({ start: node.start, end: node.start + 5, text: "let" });
      wraps.push({ start: end, end, before: "", after: `;${again.map((d) => `${S}.again([${heldIn(d.init as Node)}], () => { ${(d.id as Node).name} = ${written(d.init as Node)}; });`).join("")}` });
      for (const d of again) loose.add(String((d.id as Node).name));
      return;
    }
    // `export default NAME` hands out a copy. This says the same and stays connected.
    if (node.type === "ExportDefaultDeclaration" && (node.declaration as Node).type === "Identifier" && loose.has(String((node.declaration as Node).name))) return void swaps.push({ start: node.start, end: node.end, text: `export { ${(node.declaration as Node).name} as default };` });
    // An object or list made from numbers keeps its own copies.
    if (node.type === "ObjectExpression" || node.type === "ArrayExpression") {
      const parts = node.type === "ObjectExpression"
        ? (node.properties as Node[]).filter((p) => p.type === "ObjectProperty" && !p.computed).map((p) => [source.slice((p.key as Node).start, (p.key as Node).end), p.value as Node] as const)
        : (node.elements as (Node | null)[]).map((e, i) => [String(i), e] as const);
      const kept = parts.filter((p): p is [string, Node] => Boolean(p[1]) && pure(p[1]!) && heldIn(p[1]!).length > 0);
      const at = kept.length ? site(kept.flatMap(([, value]) => heldIn(value))) : undefined;
      if (at !== undefined) wraps.push({ start: node.start, end: node.end, before: `${S}.own(`, after: `, ${SITES}[${at}], () => ({ ${kept.map(([key, value]) => `${key}: ${written(value)}`).join(", ")} }))` });
      return;
    }
    // The outermost one is followed, and what is inside it comes along.
    if ((node.type === "NewExpression" || node.type === "CallExpression") && fresh(node, makers) && !(parent && (fresh(parent, makers) || (parent.type === "MemberExpression" && fresh(path.at(-2)!, makers))))) {
      const held = heldIn(node);
      const at = held.length ? site(held) : undefined;
      if (at !== undefined) wraps.push({ start: node.start, end: node.end, before: `${S}.made(`, after: `, ${SITES}[${at}], () => ${written(node)})` });
      return;
    }
    if (node.type === "AssignmentExpression" && node.operator === "=" && (node.left as Node).type === "MemberExpression" && !(node.left as Node).computed && ((node.left as Node).object as Node).type !== "Super" && ((node.left as Node).property as Node).type === "Identifier" && pure(node.right as Node)) {
      const held = heldIn(node.right as Node);
      const at = held.length ? site(held) : undefined;
      if (at === undefined) return;
      const left = node.left as Node;
      const key = String((left.property as Node).name);
      const owner = left.object as Node;
      // Only the operator outside comments belongs to the assignment.
      let equals = source.indexOf("=", left.end);
      for (const comment of tree.comments) {
        if (comment.start > equals) break;
        if (comment.end > equals) equals = source.indexOf("=", comment.end);
      }
      if (equals < left.end || equals >= (node.right as Node).start) return;
      swaps.push({ start: node.start, end: owner.start, text: `${S}.put(` }, { start: owner.end, end: equals + 1, text: `, ${JSON.stringify(key)}, ${"\n".repeat(source.slice(owner.end, equals).split("\n").length - 1)}` });
      wraps.push({ start: node.end, end: node.end, before: "", after: `, ${SITES}[${at}], () => ({ ${key}: ${written(node.right as Node)} }))` });
      return;
    }
    if (node.type === "ClassProperty" && node.value && !node.static && !node.computed && pure(node.value as Node)) {
      const held = heldIn(node.value as Node);
      const at = held.length ? site(held) : undefined;
      const value = node.value as Node;
      const key = source.slice((node.key as Node).start, (node.key as Node).end);
      if (at !== undefined) wraps.push({ start: value.start, end: value.end, before: `${S}.field(this, `, after: `, ${SITES}[${at}], () => ({ ${key}: ${written(value)} }))` });
      return;
    }
    if (FUNCTIONS.has(node.type) && node.type !== "ArrowFunctionExpression") {
      const name = functionName(node, parent);
      if (!name || node.kind === "constructor" || node.kind === "get" || node.kind === "set" || node.generator || node.type === "ClassPrivateMethod") return;
      const inside = path.findLast((p) => p.type === "ClassDeclaration" || p.type === "ClassExpression");
      const id = `${file}#${[inside && (inside.id as Node | null)?.name, name].filter(Boolean).join(".")}()`;
      if (calls.some((c) => c.id === id) || (plan.calls && !plan.calls.has(id))) return;
      const slot = plan.slot("call", id);
      calls.push({ id, slot, name, file, calls: callsIn(node), uses: usedIn(node.body as Node, keys) });
      const start = (node.body as Node).start + 1;
      const again = node.type === "ClassMethod" ? (node.static ? undefined : `this.${name}(...arguments)`) : node.type === "ObjectMethod" ? `this.${name}(...arguments)` : `${name}.apply(this, arguments)`;
      if (again) wraps.push({ start, end: start, before: "", after: `${S}.last(${slot}, () => ${again});` });
    }
  });

  for (const [node, held] of clocks) wraps.push({ start: node.start, end: node.end, before: `${S}.t([${held}], `, after: ")" });
  const constants = constantsIn(tree.program).map((d) => ({ key: `${file}#${(d.id as Node).name}`, uses: usedIn(d.init as Node, keys) }));
  if (cells.length === 0 && calls.length === 0 && sites.length === 0) return { code: source, cells, calls, constants };
  // Imports run first wherever they are written, so this line comes before anything of the app's own.
  const start = `const ${S} = globalThis.__studio ?? ${ELSEWHERE}, ${V} = ${S}.v, ${C} = ${S}.c, ${SITES} = [${sites.join(",")}]; ${S}.add([${cells.map((c) => `[${c.slot},${JSON.stringify(c.value)}]`).join(",")}]);`;
  const directive = (tree.program.directives as Node[]).at(-1);
  const first = directive?.end ?? (source.startsWith("#!") ? source.indexOf("\n") + 1 : Number(source.startsWith("\uFEFF")));
  wraps.push({ start: first, end: first, before: (directive ? ";" : "") + start, after: "" });
  return { code: apply(source, swaps, wraps), cells, calls, constants };
}

export function liftStyle(source: string, file: string, plan: Plan): Lifted {
  const atLine = lineReader(source);
  const cells: Cell[] = [];
  const swaps: Swap[] = [];
  const seen = new Map<string, number>();
  const rule = /\/\*[\s\S]*?\*\/|(@[\w-]+[^;{]*)|([^{};/]+)\{|([\w-]+)\s*:\s*([^;{}]+)(?=[;}])|\}/g;
  const inside: string[] = [];
  for (let match = rule.exec(source); match; match = rule.exec(source)) {
    if (match[1]) {
      if (source[rule.lastIndex] === "{") inside.push(match[1].trim()), (rule.lastIndex += 1);
    } else if (match[2]) inside.push(match[2].trim());
    else if (match[0] === "}") inside.pop();
    else if (match[3] && inside.length && !/^@(?:font-face|property)/.test(inside.at(-1)!)) {
      const from = match.index + match[0].length - match[4].length;
      const value = /url\([^)]*\)|"[^"]*"|'[^']*'|var\([^)]*\)|(#[0-9a-f]{3,8})\b|(?<![\w.#-])(-?(?:\d*\.)?\d+)([a-z%]*)/gi;
      for (let hit = value.exec(match[4]); hit; hit = value.exec(match[4])) {
        if (!hit[1] && !hit[2]) continue;
        const start = from + hit.index;
        const number = hit[1] ?? hit[2];
        const where = [inside.at(-1), match[3]].join(" ");
        const nth = (seen.get(where) ?? 0) + 1;
        seen.set(where, nth);
        const id = `${file}#${where}${nth > 1 ? `.${nth}` : ""}`;
        if (plan.cells && !plan.cells.has(id)) continue;
        const slot = plan.slot("cell", id);
        cells.push({ id, slot, file, start, end: start + number.length, text: number, value: hit[1] ?? Number(hit[2]), kind: hit[1] ? "color" : "number", lang: "css", ...(hit[3] ? { unit: hit[3] } : {}), ...atLine(start), name: match[3], inside: inside.at(-1)! });
        swaps.push({ start, end: start + hit[0].length, text: `var(--s${slot}, ${hit[0]})` });
      }
    }
  }
  return { code: apply(source, swaps, []), cells, calls: [], constants: [] };
}

/** The app's file with some of its numbers written differently. Every other character stays. */
export function apply(source: string, swaps: Swap[], wraps: Wrap[]) {
  const marks = [
    ...swaps.map((s) => ({ at: s.start, order: 2, size: 0, text: s.text, skip: s.end - s.start })),
    ...wraps.flatMap((w) => [
      { at: w.start, order: 1, size: w.start - w.end, text: w.before, skip: 0 },
      { at: w.end, order: 0, size: w.end - w.start, text: w.after, skip: 0 },
    ]),
  ].sort((a, b) => a.at - b.at || a.order - b.order || a.size - b.size);
  let out = "";
  let at = 0;
  for (const mark of marks) {
    if (mark.at < at) throw new Error(`Two changes overlap at ${mark.at}`);
    out += source.slice(at, mark.at);
    // `return[1.5]` needs no space, and what takes its place does.
    out += (/[\w$]$/.test(out) && /^[\w$]/.test(mark.text) ? " " : "") + mark.text;
    at = mark.at + mark.skip;
  }
  return out + source.slice(at);
}

function walk(node: Node, path: Node[], visit: (node: Node, path: Node[]) => boolean | void) {
  if (visit(node, path) === false) return;
  const inner = [...path, node];
  for (const key in node) {
    if (key === "loc" || key.endsWith("Comments") || key === "typeAnnotation" || key === "returnType" || key === "typeParameters" || key === "extra") continue;
    const value = node[key];
    for (const child of Array.isArray(value) ? value : [value]) if (child && typeof (child as Node).type === "string") walk(child as Node, inner, visit);
  }
}

const oneLine = (code: string) => (code.includes("//") ? code : code.replace(/\s*\n\s*/g, " "));

function syntaxOf(file: string): ParserPlugin[] {
  return /\.[cm]?tsx?$/.test(file) ? (file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"]) : ["jsx"];
}

// Index line starts once per module. The syntax visitor can reach literals
// out of order, so don't assume each value follows the previous one.
function lineReader(source: string) {
  const starts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) starts.push(i + 1);
  return (at: number) => {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (starts[mid] <= at) lo = mid;
      else hi = mid;
    }
    const end = hi < starts.length ? starts[hi] - 1 : source.length;
    return { line: lo + 1, code: source.slice(starts[lo], end).trim().slice(0, 160) };
  };
}

function isValue(node: Node, parent: Node, path: Node[], color: boolean) {
  if (parent.type.startsWith("TS") || parent.type === "ImportDeclaration" || parent.type === "JSXAttribute") return false;
  if ((parent.type === "ObjectProperty" || parent.type === "ClassProperty" || parent.type === "ObjectMethod" || parent.type === "ClassMethod") && parent.key === node) return false;
  if (color) return true;
  const number = Number((node.type === "UnaryExpression" ? (node.argument as Node) : node).value) * (node.type === "UnaryExpression" ? -1 : 1);
  // `2.0` is written like an amount. Keep writes whole numbers that way, so they are still found afterwards.
  const whole = Number.isInteger(number) && !rawOf(node).includes(".");
  if (parent.type === "MemberExpression" || parent.type === "SwitchCase") return false;
  // `line[i + 3]` addresses a value, however deep the 3 sits.
  if (whole && path.some((p, i) => p.type === "MemberExpression" && p.computed && path[i + 1] === p.property && !path.slice(i + 1).some((q) => q.type === "CallExpression"))) return false;
  if (parent.type === "BinaryExpression" && /^(?:%|[=!]==?|\||&|\^|<<|>>>?)$/.test(String(parent.operator)) && whole) return false;
  if ((parent.type === "CallExpression" || parent.type === "NewExpression") && COUNTED.test(calleeName(parent))) return false;
  if (!whole) return true;
  if (path.some((p, i) => p.type === "ForStatement" && path[i + 1] !== p.body)) return false;
  if (parent.type === "NewExpression" && /Array$|Buffer$|Attribute$/.test(calleeName(parent))) return false;
  if (parent.type === "BinaryExpression" && [parent.left, parent.right].some((side) => /^(?:PI|TAU)$/.test(String(((side as Node).property as Node | undefined)?.name ?? (side as Node).name ?? "")))) return false;
  // `strength: 1` and `1.0` are often a level at its middle. A bare 1 or 0 almost never is.
  const named = parent.type === "ObjectProperty" || parent.type === "ClassProperty" || parent.type === "VariableDeclarator" || (parent.type === "AssignmentExpression" && parent.operator === "=");
  return Math.abs(number) >= 2 || (number === 1 && named);
}

const rawOf = (node: Node) => String(((node.type === "UnaryExpression" ? (node.argument as Node) : node).extra as { raw?: string } | undefined)?.raw ?? "");

function tight(source: string, at: { start: number; end: number }): Pick<Cell, "tight"> {
  if (/[\w$]/.test(source[at.start - 1] ?? "")) return { tight: "any" };
  return source[at.start - 1] === "-" || /^\s*\*\*/.test(source.slice(at.end, at.end + 20)) ? { tight: "minus" } : {};
}

function calleeName(call: Node) {
  const callee = call.callee as Node;
  return String((callee.property as Node | undefined)?.name ?? callee.name ?? "");
}

function functionName(node: Node, parent?: Node) {
  const own = (node.id as Node | null)?.name ?? ((node.key as Node | undefined)?.type === "Identifier" ? (node.key as Node).name : undefined);
  if (own) return String(own);
  return parent?.type === "VariableDeclarator" && node.type !== "FunctionExpression" ? String((parent.id as Node).name) : undefined;
}

function nameOf(node: Node, path: Node[]) {
  let name = "";
  let fn = "";
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const p = path[i];
    if (FUNCTIONS.has(p.type)) {
      const own = functionName(p, path[i - 1]) ?? (path[i - 1]?.type === "VariableDeclarator" ? String((path[i - 1].id as Node).name) : "");
      if (own) {
        fn = own;
        break;
      }
      continue;
    }
    if (p.type === "VariableDeclarator" && !name) name = (p.id as Node).type === "Identifier" ? String((p.id as Node).name) : "";
    else if (p.type === "ObjectProperty" || p.type === "ClassProperty") {
      const key = String((p.key as Node).name ?? (p.key as Node).value ?? "");
      name = name ? `${key}.${name}` : key;
    } else if (p.type === "AssignmentExpression" && !name) name = String(((p.left as Node).property as Node | undefined)?.name ?? (p.left as Node).name ?? "");
    else if (p.type === "VariableDeclarator" && (p.id as Node).type === "Identifier") name = `${(p.id as Node).name}.${name}`;
    else if ((p.type === "CallExpression" || p.type === "NewExpression") && !name) name = calleeName(p);
  }
  return { name, inside: fn };
}

function shaderName(path: Node[]) {
  for (const p of path.toReversed()) {
    if (p.type === "ObjectProperty") return String((p.key as Node).name ?? "");
    if (p.type === "VariableDeclarator") return String((p.id as Node).name ?? "");
    if (FUNCTIONS.has(p.type)) return functionName(p) ?? "shader";
  }
  return "shader";
}

const lastName = (node: Node) => String((node.property as Node | undefined)?.name ?? node.name ?? "");

// Climbs through products and sums to a factor that is a clock: `this.time * (0.5 + speed * 1.6)`.
function clockOf(node: Node, path: Node[]): Node | undefined {
  let inner = node;
  for (const p of path.toReversed()) {
    if (p.type !== "BinaryExpression" || !["*", "+", "-"].includes(String(p.operator))) return;
    if (p.operator === "*") {
      const clock = factorsOf((p.left === inner ? p.right : p.left) as Node).find((f) => isClock(lastName(f)));
      if (clock) return clock;
    }
    inner = p;
  }
}

const factorsOf = (node: Node): Node[] => (node.type === "BinaryExpression" && node.operator === "*" ? [...factorsOf(node.left as Node), ...factorsOf(node.right as Node)] : [node]);

// `time * SWAY.rate` makes the number behind `SWAY.rate` a speed, as long as it is used for nothing else.
function turnedNames(program: Node) {
  const uses = new Map<string, { clock?: Node; count: number }>();
  walk(program, [], (node, path) => {
    const parent = path.at(-1);
    if (node.type !== "MemberExpression" || node.computed || parent?.type === "MemberExpression" || (parent?.type === "AssignmentExpression" && parent.left === node)) return;
    const name = lastName(node);
    const clock = parent?.type === "BinaryExpression" && parent.operator === "*" ? clockOf(node, path) : undefined;
    const use = uses.get(name) ?? { count: 0 };
    uses.set(name, { clock: use.clock ?? clock, count: use.count + (clock ? 0 : 1) });
  });
  return (name: string) => {
    const use = name.includes(".") || uses.has(name) ? uses.get(name.split(".").at(-1)!) : undefined;
    return use && use.count === 0 ? use.clock : undefined;
  };
}

/** True when working it out again gives the same answer and does nothing else. */
function pure(node: Node, known?: Set<string>): boolean {
  switch (node.type) {
    case "NumericLiteral":
    case "StringLiteral":
    case "BooleanLiteral":
    case "NullLiteral":
      return true;
    case "ThisExpression":
      return !known;
    case "Identifier":
      return !known || known.has(String(node.name));
    case "UnaryExpression":
      return node.operator !== "delete" && pure(node.argument as Node, known);
    case "BinaryExpression":
    case "LogicalExpression":
      return pure(node.left as Node, known) && pure(node.right as Node, known);
    case "ConditionalExpression":
      return [node.test, node.consequent, node.alternate].every((n) => pure(n as Node, known));
    case "MemberExpression":
      // How long a list is changes while the app runs, and the code only ever read it once.
      return pureMath(node) || ((node.computed || !known || lastName(node) !== "length") && pure(node.object as Node, known) && (!node.computed || pure(node.property as Node, known)));
    case "CallExpression":
      return pureMath(node.callee as Node) && (node.arguments as Node[]).every((a) => pure(a, known));
    default:
      return false;
  }
}

const pureMath = (node: Node) => node.type === "MemberExpression" && (node.object as Node).name === "Math" && ((node.property as Node).name as string) !== "random";

/** Arguments a constructor can be given again: plain values, and plain objects and lists of them. */
function made(node: Node): boolean {
  if (node.type === "ObjectExpression") return (node.properties as Node[]).every((p) => p.type === "ObjectProperty" && !p.computed && made(p.value as Node));
  if (node.type === "ArrayExpression") return (node.elements as (Node | null)[]).every((e) => e && made(e));
  return pure(node);
}

/** Names a constructor can be called by again: value types of the browser, and what comes from a package. */
type Makers = { arrows: Set<string>; packages: Set<string> };
// Making one of these opens, loads or attaches something.
const BUSY = /Renderer|Composer|Loader|Audio|Sound|Controls|Worker|Socket|Observer|Channel|GUI|Pane$|Pass$|Manager|Context|Player|Video|Image|Request|Source|Stats|Element/i;
const PLAIN = /^(?:\w+Array|Map|Set|DOMPoint|DOMMatrix|Path2D)$/;

/** Functions of one expression that hands back something new, such as `(hex) => new Color().setStyle(hex)`. */
function makersIn(program: Node): Makers {
  const makers: Makers = { arrows: new Set(), packages: new Set() };
  for (const statement of program.body as Node[]) if (statement.type === "ImportDeclaration" && /^(?:@[\w-]+\/)?[a-z][\w.-]*(?:\/|$)/i.test(String((statement.source as Node).value))) for (const s of statement.specifiers as Node[]) makers.packages.add(String((s.local as Node).name));
  for (const { id, init } of constantsIn(program) as unknown as { id: Node; init: Node }[]) if (init.type === "ArrowFunctionExpression" && fresh(init.body as Node, makers)) makers.arrows.add(String(id.name));
  return makers;
}

/**
 * Something new each time, made from plain values. Making it once more disturbs nothing. The app's own classes can do
 * anything when one is made, so they are left out.
 */
function fresh(node: Node, makers: Makers): boolean {
  const plain = (node.arguments as Node[] | undefined)?.every((a) => made(a) || fresh(a, makers));
  if (!plain) return false;
  const callee = node.callee as Node;
  if (node.type === "NewExpression") {
    if (!pure(callee)) return false;
    const root = callee.type === "MemberExpression" ? (callee.object as Node) : callee;
    return callee.type === "Identifier" && PLAIN.test(String(callee.name)) ? true : makers.packages.has(String(root.name)) && !BUSY.test(lastName(callee));
  }
  if (node.type !== "CallExpression") return false;
  return callee.type === "Identifier" ? makers.arrows.has(String(callee.name)) : callee.type === "MemberExpression" && !callee.computed && fresh(callee.object as Node, makers);
}

function constantsIn(program: Node) {
  return (program.body as Node[]).flatMap((statement) => {
    const real = statement.type === "ExportNamedDeclaration" && statement.declaration ? (statement.declaration as Node) : statement;
    return real.type === "VariableDeclaration" && real.kind === "const" ? (real.declarations as Node[]).filter((d) => (d.id as Node).type === "Identifier" && d.init) : [];
  });
}

/** What a name at the top of this file stands for, here or in the file it comes from. */
function keysIn(program: Node, file: string) {
  const keys = new Map<string, string>();
  for (const d of constantsIn(program)) keys.set(String((d.id as Node).name), `${file}#${(d.id as Node).name}`);
  for (const statement of program.body as Node[]) {
    if (statement.type !== "ImportDeclaration") continue;
    const from = String((statement.source as Node).value);
    if (!from.startsWith(".")) continue;
    for (const s of statement.specifiers as Node[]) if (s.type === "ImportSpecifier") keys.set(String((s.local as Node).name), `${posix.join(posix.dirname(file), from)}#${(s.imported as Node).name ?? (s.imported as Node).value}`);
  }
  return keys;
}

function usedIn(node: Node, keys: Map<string, string>) {
  const used = new Set<string>();
  const look = (n: Node, path: Node[]) => {
    const parent = path.at(-1);
    if (n.type !== "Identifier" || !keys.has(String(n.name))) return;
    if (parent && !parent.computed && (parent.property === n || (parent.key === n && !parent.shorthand))) return;
    used.add(keys.get(String(n.name))!);
  };
  walk(node, [], look);
  return [...used];
}

function moduleNames(program: Node) {
  const names = new Set<string>();
  for (const statement of program.body as Node[]) {
    const real = statement.type === "ExportNamedDeclaration" && statement.declaration ? (statement.declaration as Node) : statement;
    if (real.type === "ImportDeclaration") for (const s of real.specifiers as Node[]) names.add(String((s.local as Node).name));
    if (real.type === "VariableDeclaration" && real.kind === "const") for (const d of real.declarations as Node[]) if ((d.id as Node).type === "Identifier") names.add(String((d.id as Node).name));
  }
  return names;
}

function callsIn(node: Node) {
  const names = new Set<string>();
  walk(node.body as Node, [], (n) => {
    if (n.type === "CallExpression") names.add(calleeName(n));
  });
  names.delete("");
  return [...names];
}
