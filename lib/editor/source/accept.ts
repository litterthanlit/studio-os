// What a component does with a look it is given where it is used. One that ignores it can be taught to take a style,
// in the few lines that say so, and every other use of it stays exactly as it was.
import { parse, type ParserPlugin } from "@babel/parser";
import type { Put } from "./css";
import { readFile, type ReadPart } from "./read";

export type Takes = {
  style: boolean;
  className: boolean;
  /** How to make it take a style. `root` is the element that will wear it, and `as` what the style is called there. */
  door?: { puts: Put[]; root: ReadPart; as: string };
  /** Why that can't be written safely. */
  why?: string;
};

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const node = (it: unknown) => (it && typeof (it as Node).type === "string" ? (it as Node) : undefined);
const nodes = (it: unknown) => (Array.isArray(it) ? it.filter((n): n is Node => !!node(n)) : []);
const nameOf = (it: unknown) => String(node(it)?.name ?? node(it)?.value ?? "");
const inside = (it: Node) => Object.entries(it).flatMap(([key, value]) => (key === "loc" || key === "extra" || key.endsWith("Comments") ? [] : Array.isArray(value) ? nodes(value) : node(value) ? [value as Node] : []));
const isFunction = (it: Node) => /^(?:ArrowFunction|Function)(?:Expression|Declaration)$/.test(it.type);

/** `name` is how the file itself calls it, or `default` for a default export without a name. */
export function takesLook(source: string, file: string, name: string): Takes {
  const typed = /\.[cm]?tsx?$/.test(file);
  const plugins: ParserPlugin[] = typed ? ["typescript", "jsx"] : ["jsx"];
  const { program } = parse(source, { sourceType: "module", plugins }) as unknown as { program: Node };
  const { fn, wrapped } = functionIn(program, name);
  if (!fn) return { style: false, className: false, why: "Studio can’t follow how it is made." };
  const roots = rootsOf(fn);
  const param = nodes(fn.params)[0];
  const pattern = param?.type === "AssignmentPattern" ? node(param.left) : param;
  const properties = pattern?.type === "ObjectPattern" ? nodes(pattern.properties) : [];
  const whole = pattern?.type === "Identifier" ? nameOf(pattern) : undefined;
  const rest = properties.find((p) => p.type === "RestElement");
  const spread = whole ?? (rest && nameOf(rest.argument));
  const localOf = (key: string) => {
    const it = properties.find((p) => p.type === "ObjectProperty" && nameOf(p.key) === key);
    const value = node(it?.value);
    return it && nameOf(value?.type === "AssignmentPattern" ? value.left : value);
  };
  const takes = (key: string) => {
    const local = localOf(key);
    return roots.length > 0 && roots.every((root) => {
      if (root.type !== "JSXElement") return false;
      return nodes((root.openingElement as Node).attributes).some((a) => {
        if (a.type === "JSXSpreadAttribute") return local === undefined && !!spread && nameOf(a.argument) === spread;
        return nameOf(a.name) === key && mentions(a, (n) => (local !== undefined && n.type === "Identifier" && nameOf(n) === local)
          || (!!spread && n.type === "MemberExpression" && nameOf(n.object) === spread && nameOf(n.property) === key));
      });
    });
  };
  const [style, className] = [takes("style"), takes("className")];
  if (style) return { style, className };
  const no = (why: string): Takes => ({ style, className, why });

  const [root] = roots;
  if (roots.length !== 1) return no("It draws different things at different times.");
  if (root.type !== "JSXElement") return no("It draws several things side by side.");
  const part = readFile(source, file).parts.find((p) => p.from === root.start);
  if (!part || part.use) return no("It is built on another component.");
  if (part.inline.how === "code") return no("Its own style is worked out while the app runs.");
  if (localOf("style") !== undefined) return no("It uses the style it is given for something else.");

  const as = mentions(fn, (n) => n.type === "Identifier" && nameOf(n) === "style") ? "styleHere" : "style";
  const puts: Put[] = [];
  const type = `{ style?: import("react").CSSProperties }`;
  if (!param) {
    // The first bracket after the name is the empty list of parameters.
    const at = source.indexOf("(", fn.id ? (fn.id as Node).end : fn.start) + 1;
    puts.push({ start: at, end: at, text: `{ ${as === "style" ? as : `style: ${as}`} }${typed ? `: ${type}` : ""}` });
  } else {
    const annotation = node(node(pattern?.typeAnnotation)?.typeAnnotation);
    if (typed && (!annotation || wrapped)) return no("Its types are written somewhere Studio doesn’t change.");
    if (annotation) {
      const both = /^TS(?:Union|Function|Conditional)Type$/.test(annotation.type);
      if (both) puts.push({ start: annotation.start, end: annotation.start, text: "(" });
      puts.push({ start: annotation.end, end: annotation.end, text: `${both ? ")" : ""} & ${type}` });
    }
    if (pattern?.type === "ObjectPattern") {
      const word = as === "style" ? as : `style: ${as}`;
      const last = properties.filter((p) => p !== rest).at(-1);
      if (last) puts.push({ start: last.end, end: last.end, text: `, ${word}` });
      else puts.push({ start: pattern.start + 1, end: pattern.start + 1, text: ` ${word}${rest ? "," : " "}` });
    } else if (!whole) return no("Studio can’t follow how it is made.");
  }
  return { style, className, door: { puts, root: part, as: whole ? `${whole}.style` : as } };
}

function mentions(it: Node, is: (n: Node) => boolean): boolean {
  return is(it) || inside(it).some((child) => {
    // `style` as a key or an attribute is a word, not the value called that.
    if (!it.computed && ((it.type === "ObjectProperty" && child === it.key && !it.shorthand) || (it.type === "MemberExpression" && child === it.property))) return false;
    return mentions(child, is);
  });
}

/** `memo` and `forwardRef` stand between a name and the function. */
function functionIn(program: Node, name: string): { fn?: Node; wrapped: boolean } {
  const made = new Map<string, Node>();
  for (const it of nodes(program.body)) {
    const own = /^Export(?:Named|Default)Declaration$/.test(it.type) ? node(it.declaration) : it;
    if (!own) continue;
    if (own.type === "VariableDeclaration") for (const d of nodes(own.declarations)) made.set(nameOf(d.id), d);
    else if (/^(?:Function|Class)Declaration$/.test(own.type) && own.id) made.set(nameOf(own.id), own);
    else if (it.type === "ExportDefaultDeclaration") made.set("default", own);
  }
  let at = made.get(name);
  let wrapped = false;
  for (let i = 0; at && i < 8 && !isFunction(at); i++) {
    if (at.type === "Identifier") at = made.get(nameOf(at));
    else if (at.type === "VariableDeclarator") {
      wrapped ||= !!node(node(at.id)?.typeAnnotation);
      at = node(at.init);
    } else if (at.type === "CallExpression") {
      wrapped ||= !!(at.typeParameters ?? at.typeArguments);
      at = nodes(at.arguments)[0];
    } else return { wrapped };
  }
  return { fn: at, wrapped };
}

/** What a component can draw at its top, leaving out the times it draws nothing. */
function rootsOf(fn: Node): Node[] {
  const roots: Node[] = [];
  const take = (it: Node | undefined): void => {
    if (!it || it.type === "NullLiteral" || it.type === "BooleanLiteral" || nameOf(it) === "undefined") return;
    if (it.type === "ParenthesizedExpression" || it.type === "TSAsExpression") return take(node(it.expression));
    if (it.type === "ConditionalExpression") return take(node(it.consequent)), take(node(it.alternate));
    if (it.type === "LogicalExpression") return take(node(it.right));
    roots.push(it);
  };
  const body = node(fn.body)!;
  if (body.type !== "BlockStatement") take(body);
  else {
    const visit = (it: Node) => {
      if (isFunction(it) || /^(?:Object|Class)Method$/.test(it.type)) return;
      if (it.type === "ReturnStatement") return take(node(it.argument));
      for (const child of inside(it)) visit(child);
    };
    visit(body);
  }
  return roots;
}
