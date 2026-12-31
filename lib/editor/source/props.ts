// The values a component asks for, read from its code without running it, so a person can fill them in.
import { parse, type ParserPlugin } from "@babel/parser";
import { serverModule, type Issue } from "./issues";

export type Prop = {
  name: string;
  /** How to ask for it. `other` is a list or an object, written as JSON. */
  kind: "number" | "text" | "switch" | "choice" | "other";
  choices?: (string | number)[];
  required: boolean;
  /** Its type, as the code says it. */
  type?: string;
};

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const node = (it: unknown) => (it && typeof (it as Node).type === "string" ? (it as Node) : undefined);
const nodes = (it: unknown) => (Array.isArray(it) ? it.filter((n): n is Node => !!node(n)) : []);
const nameOf = (it: unknown) => String(node(it)?.name ?? node(it)?.value ?? "");
const LONGEST_TYPE = 80;

/** Reads a file once, then gives the props of any component it exports. Code it can't follow gives none. */
export function propsIn(source: string, file: string): (name: string) => Prop[] {
  const inspect = inspectComponents(source, file);
  return name => inspect(name).props;
}

export function inspectComponents(source: string, file: string): (name: string) => { props: Prop[]; issue?: Issue } {
  let body: Node[];
  let server = false;
  try {
    const plugins: ParserPlugin[] = file.endsWith(".tsx") ? ["typescript", "jsx"] : ["jsx"];
    const { program } = parse(source, { sourceType: "module", plugins });
    server = serverModule(program);
    body = program.body as unknown as Node[];
  } catch {
    return () => ({ props: [] });
  }
  const values = new Map<string, Node>();
  const types = new Map<string, Node>();
  const exported = new Map<string, Node | undefined>();
  const declare = (it: Node | undefined) => {
    if (!it) return;
    if (it.type === "VariableDeclaration") for (const d of nodes(it.declarations)) values.set(nameOf(d.id), d);
    else if (/^(?:Function|Class)Declaration$/.test(it.type) && it.id) values.set(nameOf(it.id), it);
    else if (/^TS(?:Interface|TypeAlias)Declaration$/.test(it.type)) types.set(nameOf(it.id), it);
  };
  for (const it of body) {
    declare(it);
    declare(node(it.declaration));
    if (it.type === "ExportDefaultDeclaration") exported.set("default", node(it.declaration));
    for (const s of nodes(it.specifiers)) if (it.type === "ExportNamedDeclaration" && !it.source) exported.set(nameOf(s.exported), node(s.local));
  }
  return name => {
    const { wanted, hinted } = resolveFunction(exported.get(name) ?? values.get(name), values);
    return { props: propsFrom(wanted, source, hinted, types), issue: wanted?.async ? "async" : server ? "server" : undefined };
  };
}

function resolveFunction(wanted: Node | undefined, values: Map<string, Node>) {
  // `memo`, `forwardRef` and a name stand between the export and the function.
  let hinted: Node | undefined;
  for (let i = 0; wanted && i < 8 && !/Function/.test(wanted.type); i++) {
    if (wanted.type === "Identifier") wanted = values.get(nameOf(wanted));
    else if (wanted.type === "VariableDeclarator") {
      const annotation = node(node(node(wanted.id)?.typeAnnotation)?.typeAnnotation);
      hinted ??= nodes(node(annotation?.typeParameters ?? annotation?.typeArguments)?.params)[0];
      wanted = node(wanted.init);
    } else if (wanted.type === "CallExpression") wanted = nodes(wanted.arguments)[0];
    else wanted = node(wanted.expression);
  }
  return { wanted, hinted };
}

function propsFrom(wanted: Node | undefined, source: string, hinted: Node | undefined, types: Map<string, Node>): Prop[] {
  let param: Node | undefined = nodes(wanted?.params)[0];
  if (param?.type === "AssignmentPattern") param = node(param.left);
  if (!param) return [];

  const defaults = new Map<string, Node | undefined>();
  if (param.type === "ObjectPattern") for (const p of nodes(param.properties)) if (p.type === "ObjectProperty") {
    const value = node(p.value);
    defaults.set(nameOf(p.key), value?.type === "AssignmentPattern" ? node(value.right) : undefined);
  }
  const found = new Map<string, Prop>();
  let typed = false;
  const collect = (type: Node | undefined, depth = 0) => {
    if (!type || depth > 6) return;
    if (type.type === "TSIntersectionType") for (const t of nodes(type.types)) collect(t, depth + 1);
    else if (type.type === "TSTypeReference") {
      const to = types.get(nameOf(type.typeName));
      for (const e of nodes(to?.extends)) collect(types.get(nameOf(e.expression)), depth + 1);
      collect(to, depth + 1);
    } else if (type.type === "TSInterfaceDeclaration") collect(node(type.body), depth + 1);
    else if (type.type === "TSTypeAliasDeclaration") collect(node(type.typeAnnotation), depth + 1);
    else for (const m of nodes(type.members ?? type.body)) {
      typed = true;
      if (m.type !== "TSPropertySignature" || m.computed) continue;
      const key = nameOf(m.key);
      const says = node(node(m.typeAnnotation)?.typeAnnotation);
      const asked = says && kindOf(says, types);
      if (asked) found.set(key, { name: key, ...asked, required: !m.optional && !defaults.get(key), type: source.slice(says.start, says.end).replace(/\s+/g, " ").slice(0, LONGEST_TYPE) });
      else found.delete(key);
    }
  };
  collect(node(node(param.typeAnnotation)?.typeAnnotation) ?? hinted);
  // Plain JavaScript, and a type from another file, leave only names and what they fall back to.
  if (!typed) for (const [key, value] of defaults) {
    const kind = { NumericLiteral: "number", StringLiteral: "text", BooleanLiteral: "switch" }[value?.type ?? ""] as Prop["kind"] | undefined;
    if (!/Function/.test(value?.type ?? "") && !/^on[A-Z]/.test(key)) found.set(key, { name: key, kind: kind ?? "other", required: false });
  }
  return [...found.values()].sort((a, b) => Number(b.required) - Number(a.required));
}

/** Nothing for a function: it isn't a value anyone can write down here. */
function kindOf(type: Node, types: Map<string, Node>, depth = 0): Pick<Prop, "kind" | "choices"> | undefined {
  switch (type.type) {
    case "TSNumberKeyword": return { kind: "number" };
    case "TSStringKeyword": return { kind: "text" };
    case "TSBooleanKeyword": return { kind: "switch" };
    case "TSFunctionType": return;
    case "TSParenthesizedType": return kindOf(node(type.typeAnnotation)!, types, depth);
    case "TSLiteralType": {
      const value = node(type.literal)?.value;
      return typeof value === "string" || typeof value === "number" ? { kind: "choice", choices: [value] } : { kind: "other" };
    }
    case "TSUnionType": {
      const each = nodes(type.types).filter((t) => !/^TS(?:Undefined|Null)Keyword$/.test(t.type)).map((t) => kindOf(t, types, depth));
      if (each.length === 1 || !each.some(Boolean)) return each[0];
      const choices = each.flatMap((e) => e?.choices ?? []);
      return each.every((e) => e?.kind === "choice") ? { kind: "choice", choices } : { kind: "other" };
    }
    case "TSTypeReference": {
      const name = type.typeName as Node;
      const called = name.type === "TSQualifiedName" ? nameOf(name.right) : nameOf(name);
      if (/^React(?:Node|Text)$/.test(called)) return { kind: "text" };
      if (/(?:Handler|Callback|Dispatch)$/.test(called)) return;
      const to = types.get(called);
      return to?.type === "TSTypeAliasDeclaration" && depth < 6 ? kindOf(node(to.typeAnnotation)!, types, depth + 1) : { kind: "other" };
    }
    default: return { kind: "other" };
  }
}
