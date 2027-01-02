// Reads one JSX file into the parts a hand can take hold of, and marks each element with the part that draws it.
// The file on disk is never touched, and no line moves, so an error still points at the builder's own code.
import { createHash } from "node:crypto";
import { parse, type ParserPlugin } from "@babel/parser";
import type { Part, PartId } from "../document";

/** Characters in the file as it was read. */
export type Span = { start: number; end: number };
/** Class names written out in the code. `maybe` is one that a condition decides. */
export type Words = Span & { text: string; maybe: boolean };
export type Classes =
  | { how: "none" }
  /** `styles.card` names a rule in another file. */
  | { how: "written"; words: Words[]; modules: { file: string; name: string }[]; joined?: true; opaque?: true }
  | { how: "code" };
export type Inline =
  | { how: "none" }
  | { how: "object"; at: number; empty: boolean; keys: Record<string, Span & { key: Span; fixed: boolean }> }
  | { how: "code" };
export type Copy = (Span & { text: string; quoted: boolean }) | null;
export type ReadPart = Part & {
  id: PartId;
  /** An app component where it is used, not the element that draws it. */
  use: boolean;
  /** Where the element starts. */
  from: number;
  /** Where a new attribute goes: after the class names, or first. */
  at: number;
  classes: Classes;
  inline: Inline;
  copy: Copy;
};
export type ReadFile = { file: string; parts: ReadPart[]; marked: string };

export const PART = "data-studio-part";
export const USE = "data-studio-use";

type Node = { type: string; start: number; end: number; loc: { start: { line: number } }; [key: string]: unknown };
type Element = Node & { openingElement: Node & { name: Node; attributes: Node[]; typeParameters?: Node; typeArguments?: Node }; children: Node[] };

const NOT_DRAWN = new Set(["html", "head", "body", "title", "meta", "link", "script", "style", "base", "br", "wbr", "option", "optgroup", "source", "track", "param", "template", "noscript"]);
// These draw nothing of their own, and some complain about an attribute they don't know.
const NO_ELEMENT = /(?:Provider|Consumer|Context|Boundary|Portal|Presence|Suspense|Fragment|StrictMode|Profiler|MotionConfig|LazyMotion|Router|Routes?|Outlet)$/;
const JOINERS = /^(?:cn|cx|clsx|classNames|classnames|twMerge|twJoin)$/;

// A part ID is an address, not proof of what now occupies it. Compare the
// JSX itself, including expressions, attributes and children. Drop positions,
// formatting and comments. Never store source text in the design.
const digest = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 22);
// A layout container can survive a rewrite of its children. Leaves and
// controls still need their complete JSX, including words and expressions.
const CONTAINER = /^(?:div|section|article|main|aside|nav|header|footer|form|fieldset|figure|ul|ol|li|table|thead|tbody|tfoot|tr|td|th)$/;

function identify(nodes: Map<ReadPart, Element>, scopes: Map<ReadPart, Node>) {
  const signatures = new Map<Node, string>();
  const peers = new Map<string, number>();
  const openings = new Map<ReadPart, string>();
  const siblings = new Map<string, number>();
  const kind = (p: ReadPart) => p.id.slice(0, p.id.lastIndexOf("."));
  const group = (p: ReadPart) => kind(p) + ":" + p.identity;
  function signature(node: Node) {
    const known = signatures.get(node);
    if (known) return known;
    const syntax = JSON.stringify(node, (key, value) => {
      if (key === "loc" || key === "start" || key === "end" || key === "extra" || key.endsWith("Comments")) return;
      if (key === "children" && Array.isArray(value)) return value.filter(child =>
        !(child.type === "JSXText" && !child.value.trim()) && child.expression?.type !== "JSXEmptyExpression");
      if (value?.type === "JSXText") return value.value.trim().replace(/\s+/g, " ");
      return signatures.get(value) ?? value;
    });
    const result = digest(syntax);
    signatures.set(node, result);
    return result;
  }
  // Children first, so deeply nested JSX is serialized just once.
  for (const [part, element] of [...nodes].reverse()) {
    part.identity = signature(element);
    if (CONTAINER.test(part.tag)) {
      // Count *all* siblings, including empty boxes that could become populated.
      const key = JSON.stringify([part.parent ?? kind(part), signature(element.openingElement)]);
      siblings.set(key, (siblings.get(key) ?? 0) + 1);
      if (element.children.some(child => child.type === "JSXElement" || child.type === "JSXFragment"))
        openings.set(part, key);
    }
    const key = group(part);
    peers.set(key, (peers.get(key) ?? 0) + 1);
  }
  // Identical elements can trade places inside different rows. For those,
  // require matching enclosing JSX too, including the number of copies.
  const parents = new Map<PartId, ReadPart>();
  for (const part of nodes.keys()) {
    const count = peers.get(group(part))!;
    if (count > 1) {
      // Root fragments have no editable parent. Their binding distinguishes
      // identical fragments assigned to different fields in the same component.
      const context = part.parent ? parents.get(part.parent)?.identity : signature(scopes.get(part)!);
      part.repeated = part.identity;
      part.identity = digest(JSON.stringify([part.identity, count, context]));
    }
    const opening = openings.get(part);
    if (opening && siblings.get(opening) === 1) {
      // Include the enclosing place. Swapping two addressed rows must not
      // exchange their otherwise unique child boxes.
      const parent = part.parent && parents.get(part.parent);
      const scope = scopes.get(part);
      const binding = scope?.type === "VariableDeclarator" ? signature(scope.id as Node) : null;
      // Direct words and data expressions belong to this part. Only discount
      // the markup of children that draw their own parts.
      const element = nodes.get(part)!;
      const children = element.children.filter(child => child.type !== "JSXElement" && child.type !== "JSXFragment");
      const own = signature({ ...element, children });
      part.box = digest(JSON.stringify([opening, parent ? parent.box ?? parent.identity : binding, own]));
    }
    parents.set(part.id, part);
  }
}

/** In Tailwind, only a complete, unconditional class list can take a new utility. */
export const canAddClass = (classes: Classes) => classes.how === "none" ||
  (classes.how === "written" && !classes.joined && classes.words.some(w => !w.maybe));

/** Local builds and the hosted reread at the pin must save the same evidence. */
export function designPart(p: ReadPart, tailwind: boolean): Part {
  const made = tailwind ? !canAddClass(p.classes) : p.inline.how === "code";
  return { name: p.name, tag: p.tag, file: p.file, line: p.line, parent: p.parent, identity: p.identity,
    ...(p.box ? { box: p.box } : {}), ...(p.repeated ? { repeated: p.repeated } : {}),
    ...(p.copy ? { words: true } : {}), ...(made ? { made: true } : {}) };
}

export function readFile(source: string, file: string): ReadFile {
  const plugins: ParserPlugin[] = /\.[cm]?tsx?$/.test(file) ? ["typescript", "jsx"] : ["jsx"];
  const program = (parse(source, { sourceType: "module", plugins }) as unknown as { program: Node }).program;
  const imports = modulesIn(program, file);
  const parts: ReadPart[] = [];
  const elements = new Map<ReadPart, Element>();
  const scopes = new Map<ReadPart, Node>();
  const marks: { at: number; text: string }[] = [];
  const count = new Map<string, number>();

  const visit = (node: Node, component: string, parent: PartId | null, root: boolean, scope: Node) => {
    if (node.type === "JSXElement") {
      const element = node as Element;
      const { openingElement: open } = element;
      const { tag, host } = tagOf(open.name, source);
      let inside = parent;
      if (host ? !NOT_DRAWN.has(tag) : !NO_ELEMENT.test(tag)) {
        const key = `${component}.${tag}`;
        const nth = (count.get(key) ?? 0) + 1;
        count.set(key, nth);
        const id = `${file}#${key}.${nth}`;
        const at = (open.typeParameters ?? open.typeArguments ?? open.name).end;
        const copy = copyOf(element, source);
        parts.push({ id, name: nameOf(element, tag, host, root ? component : "", copy), tag, file, line: node.loc.start.line, parent, use: !host, from: node.start, at: attributeNode(open.attributes, "className")?.end ?? at, classes: classesOf(attribute(open.attributes, "className"), source, imports), inline: inlineOf(attribute(open.attributes, "style")), copy });
        elements.set(parts[parts.length - 1], element);
        if (!parent) scopes.set(parts[parts.length - 1], scope);
        marks.push({ at, text: ` ${host ? PART : USE}=${JSON.stringify(id)}` });
        inside = id;
      }
      for (const a of open.attributes) visit(a, component, inside, false, scope);
      // An icon is one part. Its paths are a drawing, not layout.
      if (tag !== "svg") for (const child of element.children) visit(child, component, inside, !host && root && NO_ELEMENT.test(tag), scope);
      return;
    }
    const named = componentName(node);
    const enclosing = named || node.type === "VariableDeclarator" ? node : scope;
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key === "extra" || key.endsWith("Comments") || /^type(?:Annotation|Parameters|Arguments)$/.test(key) || key === "returnType") continue;
      for (const child of Array.isArray(value) ? value : [value]) if (child && typeof (child as Node).type === "string") visit(child as Node, named ?? component, named ? null : parent, named ? true : root, enclosing);
    }
  };
  visit(program, "File", null, false, program);
  identify(elements, scopes);

  let marked = "";
  let from = 0;
  for (const { at, text } of marks.sort((a, b) => a.at - b.at)) (marked += source.slice(from, at) + text), (from = at);
  return { file, parts, marked: marked + source.slice(from) };
}

/** `motion.div` draws a div. `Card.Title` is a component. */
function tagOf(name: Node, source: string) {
  if (name.type === "JSXMemberExpression") {
    const [object, property] = [name.object as Node, name.property as Node].map((n) => source.slice(n.start, n.end));
    if (/^(?:motion|m|animated)$/.test(object) && /^[a-z]/.test(property)) return { tag: property, host: true };
    return { tag: `${object}.${property}`, host: false };
  }
  const tag = source.slice(name.start, name.end);
  return { tag, host: /^[a-z]/.test(tag) };
}

const capital = (it: unknown): it is string => typeof it === "string" && /^[A-Z]/.test(it);

/** Functions with a capital name draw something. `memo` and `forwardRef` stand between the name and the function. */
function componentName(node: Node): string | undefined {
  const name = (node.id as Node | null | undefined)?.name;
  if (!capital(name)) return;
  if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") return name;
  if (node.type !== "VariableDeclarator") return;
  let init = node.init as Node | null;
  while (init?.type === "CallExpression") init = ((init.arguments as Node[])[0] ?? null) as Node | null;
  return init && /^(?:ArrowFunction|Function|Class)Expression$/.test(init.type) ? name : undefined;
}

/** Style files this file imports by name. */
function modulesIn(program: Node, file: string) {
  const found = new Map<string, string>();
  for (const s of program.body as Node[]) {
    if (s.type !== "ImportDeclaration") continue;
    const from = String((s.source as Node).value);
    if (!/\.module\.css$/.test(from)) continue;
    const at = from.startsWith(".") ? beside(file, from) : from;
    for (const it of s.specifiers as Node[]) if (it.type !== "ImportSpecifier") found.set(String((it.local as Node).name), at);
  }
  return found;
}

/** The value of an attribute, `null` when it isn't there, `undefined` when a spread after it could replace it. */
/** `../a.css` as seen from `src/B.tsx`, without Node, so a page can read code too. */
function beside(file: string, from: string) {
  const path = file.split("/").slice(0, -1);
  for (const step of from.split("/")) {
    if (step === "..") path.pop();
    else if (step !== ".") path.push(step);
  }
  return path.join("/");
}

const attributeNode = (attributes: Node[], name: string) => attributes.find((a) => a.type === "JSXAttribute" && (a.name as Node).name === name);
function attribute(attributes: Node[], name: string): Node | null {
  const it = attributeNode(attributes, name);
  if (!it) return null;
  const value = it.value as Node | null;
  return value?.type === "JSXExpressionContainer" ? (value.expression as Node) : (value ?? it);
}

function classesOf(value: Node | null, source: string, modules: Map<string, string>): Classes {
  if (!value) return { how: "none" };
  const words: Words[] = [];
  const found: { file: string; name: string }[] = [];
  let unread = false;
  let joined = false;
  let opaque = false;
  const edge = (n: Node, side: "left" | "right") => {
    while (n.type === "BinaryExpression" && n.operator === "+") n = n[side] as Node;
    return n.type === "StringLiteral" ? String(n.value) : "";
  };
  const take = (start: number, end: number, maybe: boolean) => {
    const text = source.slice(start, end);
    // A blank between two expressions belongs to both. Keep a standalone empty attribute editable.
    if (!text.trim() && (start !== value.start + 1 || end !== value.end - 1)) return;
    // An escape or an entity stands for other characters than the ones here.
    if (/[\\&]/.test(text) && !/^[^\\]*\[&[^\\]*$/.test(text)) unread = true;
    else words.push({ start, end, text, maybe });
  };
  const look = (n: Node, maybe: boolean, inJoiner = false): void => {
    if (n.type === "ParenthesizedExpression" || n.type === "TSAsExpression" || n.type === "TSNonNullExpression" || n.type === "TSSatisfiesExpression") {
      return look(n.expression as Node, maybe, inJoiner);
    }
    if (n.type === "StringLiteral") return take(n.start + 1, n.end - 1, maybe);
    if (n.type === "NullLiteral" || n.type === "BooleanLiteral") return;
    if (n.type === "Identifier") {
      if (n.name === "undefined" || n.name === "className") return;
      opaque = true;
      return;
    }
    if (n.type === "TemplateLiteral") {
      const literals = n.quasis as Node[];
      for (const [i, q] of literals.entries()) {
        const text = source.slice(q.start, q.end);
        const between = i > 0 && i < literals.length - 1;
        if (between && !text) joined = true;
        if (!text) continue;
        if ((i > 0 && !/^\s/.test(text)) || (i < literals.length - 1 && !/\s$/.test(text))) joined = true;
        take(q.start, q.end, maybe);
      }
      for (const e of n.expressions as Node[]) look(e, maybe, false);
      return;
    }
    if (n.type === "BinaryExpression" && n.operator === "+") {
      const left = n.left as Node, right = n.right as Node;
      if (!/\s$/.test(edge(left, "right")) && !/^\s/.test(edge(right, "left"))) joined = true;
      look(left, maybe, false);
      return look(right, maybe, false);
    }
    if (n.type === "ConditionalExpression") return look(n.consequent as Node, true, inJoiner), look(n.alternate as Node, true, inJoiner);
    if (n.type === "LogicalExpression") {
      if (n.operator === "&&") return look(n.right as Node, true, inJoiner);
      return look(n.left as Node, true, inJoiner), look(n.right as Node, true, inJoiner);
    }
    if (n.type === "CallExpression") {
      const callee = n.callee as Node;
      if (callee.type === "Identifier" && JOINERS.test(String(callee.name))) {
        for (const a of n.arguments as Node[]) {
          if (a.type === "SpreadElement") opaque = true;
          else look(a, maybe, true);
        }
        return;
      }
      opaque = true;
      return;
    }
    if (n.type === "ArrayExpression") {
      for (const e of n.elements as (Node | null)[]) {
        if (!e) continue;
        if (e.type === "SpreadElement") opaque = true;
        else look(e, maybe, inJoiner);
      }
      return;
    }
    if (n.type === "ObjectExpression") {
      if (!inJoiner) {
        opaque = true;
        return;
      }
      for (const p of n.properties as Node[]) {
        if (p.type !== "ObjectProperty" || p.computed) {
          opaque = true;
          continue;
        }
        const val = p.value as Node;
        if (val.type === "BooleanLiteral" && !val.value) continue;
        const key = p.key as Node;
        if (key.type === "StringLiteral") take(key.start + 1, key.end - 1, true);
        else if (key.type === "Identifier") take(key.start, key.end, true);
        else opaque = true;
      }
      return;
    }
    if (n.type === "MemberExpression") {
      const obj = n.object as Node;
      const prop = n.property as Node;
      if (!n.computed && obj.type === "Identifier" && obj.name === "props" && prop.type === "Identifier" && prop.name === "className") return;
      const at = obj.type === "Identifier" ? modules.get(String(obj.name)) : undefined;
      const key = n.computed ? prop.value : prop.name;
      if (at && typeof key === "string" && !maybe) found.push({ file: at, name: key });
      opaque = true;
      return;
    }
    opaque = true;
  };
  look(value, false);
  // With no name of its own to add to, the whole value is worked out somewhere else.
  return unread || (!words.some((w) => !w.maybe) && !found.length) ? { how: "code" }
    : { how: "written", words, modules: found, ...(joined ? { joined: true } : {}), ...(opaque ? { opaque: true } : {}) };
}

function inlineOf(value: Node | null): Inline {
  if (!value) return { how: "none" };
  if (value.type !== "ObjectExpression") return { how: "code" };
  const keys: Extract<Inline, { how: "object" }>["keys"] = {};
  const properties = value.properties as Node[];
  for (const p of properties) {
    // What a spread holds could be anything, so nothing here is sure.
    if (p.type !== "ObjectProperty" || p.computed) return { how: "code" };
    const [key, it] = [p.key as Node, p.value as Node];
    keys[String(key.name ?? key.value)] = { start: it.start, end: it.end, key: { start: key.start, end: key.end },
      fixed: /^(?:String|Numeric)Literal$/.test(it.type) || (it.type === "UnaryExpression" && (it.argument as Node).type === "NumericLiteral") };
  }
  return { how: "object", at: properties.length ? properties.at(-1)!.end : value.start + 1, empty: !properties.length, keys };
}

/** Words written right here. Words that come from data belong to the data. */
function copyOf(element: Element, source: string): Copy {
  const inside = element.children.filter((c) => !(c.type === "JSXText" && !String(c.value).trim()));
  const own = inside.filter((c) => c.type !== "JSXElement");
  if (own.length !== 1) return null;
  const [it] = own;
  if (it.type === "JSXText") {
    const raw = source.slice(it.start, it.end);
    const start = it.start + raw.length - raw.trimStart().length;
    const end = it.end - (raw.length - raw.trimEnd().length);
    return /&\w+;|&#/.test(raw) || !/[\p{L}\p{N}]/u.test(raw) ? null : { start, end, text: raw.trim().replace(/\s*\n\s*/g, " "), quoted: false };
  }
  const value = it.type === "JSXExpressionContainer" ? (it.expression as Node) : undefined;
  return value?.type === "StringLiteral" ? { start: value.start, end: value.end, text: String(value.value), quoted: true } : null;
}

const KINDS: Record<string, string> = { ul: "List", ol: "List", li: "List item", p: "Text", span: "Text", strong: "Text", b: "Text", em: "Text", small: "Text", time: "Time", label: "Label", a: "Link", button: "Button", img: "Image", picture: "Image", svg: "Icon", input: "Field", textarea: "Field", select: "Menu", form: "Form", header: "Header", footer: "Footer", nav: "Navigation", main: "Main", aside: "Sidebar", section: "Section", article: "Article", table: "Table", tr: "Table row", td: "Table cell", th: "Table heading", canvas: "Drawing", video: "Video", hr: "Line", code: "Code", pre: "Code" };
const spaced = (name: string) => name.replace(/\./g, " ").replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
const short = (text: string) => (text.length > 28 ? `${text.slice(0, 27).trimEnd()}…` : text);

/** What a person would call it. */
function nameOf(element: Element, tag: string, host: boolean, root: string, copy: Copy): string {
  if (root) return spaced(root);
  const written = ["aria-label", "label", "title", "alt"].map((n) => attribute(element.openingElement.attributes, n)).find((v) => v?.type === "StringLiteral" && String(v.value).trim());
  const words = copy?.text ?? (written ? String(written.value) : "");
  if (!host) return words ? `${spaced(tag)} “${short(words)}”` : spaced(tag);
  if (copy) return `“${short(copy.text)}”`;
  if (written) return short(words);
  return /^h[1-6]$/.test(tag) ? "Heading" : (KINDS[tag] ?? "Box");
}
