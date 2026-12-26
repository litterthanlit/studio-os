import { readGlsl } from "./glsl";

type Node = { type: string; [key: string]: unknown };
export type Drawing = { shader: boolean; paint: boolean; parameters: Set<string> };

const PAINT = /^(?:arc|fillRect|drawImage|lineTo|bezierCurveTo|drawArrays|drawElements)$/;
const MATERIAL = /^(?:raw)?ShaderMaterial$/i;
const SHADER = /^(?:fragment|vertex)Shader$/;
const PARAMETER = /\b(?:radius|spread|amplitude|density|scale|speed|angle|depth|gravity|drift|glow|strength|hue)\b/gi;
// TypeScript that wraps or becomes running code. Every other TS node is erased.
const CAST = /^TS(?:As|Satisfies|NonNull|Instantiation)Expression$|^TSTypeAssertion$/;
const RUNS = /^TS(?:Enum\w*|Module\w*|ExportAssignment|ParameterProperty)$/;
const HOLE = "\0";

/** What a parsed module draws with. Comments, types, imports and prose say nothing about that. */
export function readDrawing(program: unknown): Drawing {
  let shader = false, paint = false;
  const names: string[] = [], chunks: string[] = [], passed: string[] = [];
  const prose = new Set<string>();
  const stack = [program as Node];

  // A shader field counts for what it is given, which can be a help string.
  function give(value: Node) {
    const node = bare(value.type === "JSXExpressionContainer" ? value.expression as Node : value);
    const text = textOf(node)?.text;
    if (text !== undefined) shader ||= !!readGlsl(text) || /^[\s\0]*\0[\s\0]*$/.test(text);
    else if (node.type === "Identifier") passed.push(node.name as string);
    else shader ||= !/^(?:Numeric|Boolean|Null|Array|Object|JSX)/.test(node.type);
  }

  for (let node = stack.pop(); node; node = stack.pop()) {
    if (node.declare || (node.type.startsWith("TS") && !CAST.test(node.type) && !RUNS.test(node.type))) continue;
    if (/^(?:Import(?:Default|Namespace)?|Export(?:Namespace)?)(?:Declaration|Specifier)$/.test(node.type)) continue;
    const written = textOf(node);
    if (written) {
      const code = readGlsl(written.text);
      if (code) chunks.push(code.text);
      shader ||= !!code?.certain;
      stack.push(...written.rest);
      continue;
    }
    switch (node.type) {
      case "Identifier": case "JSXIdentifier":
        names.push(node.name as string);
        break;
      case "CallExpression": case "OptionalCallExpression": case "NewExpression": {
        const callee = bare(node.callee as Node);
        paint ||= node.type !== "NewExpression" && !!callee.property && !callee.computed && PAINT.test(nameOf(callee));
        shader ||= MATERIAL.test(nameOf(callee));
        for (const value of node.arguments as Node[])
          if (value.type === "Identifier" && SHADER.test(value.name as string)) passed.push(value.name as string);
        break;
      }
      case "ClassDeclaration": case "ClassExpression":
        shader ||= !!node.superClass && MATERIAL.test(nameOf(node.superClass as Node));
        break;
      case "JSXOpeningElement":
        shader ||= MATERIAL.test(nameOf(node.name as Node));
        break;
      case "JSXAttribute":
        if (node.value && SHADER.test(nameOf(node.name as Node))) give(node.value as Node);
        break;
      case "AssignmentExpression":
        if ((node.left as Node).type === "MemberExpression" && SHADER.test(nameOf(node.left as Node))) give(node.right as Node);
        break;
      case "VariableDeclarator": {
        const text = node.init && textOf(bare(node.init as Node))?.text;
        if (typeof text === "string" && text.trim() && !text.includes(HOLE) && !readGlsl(text)) prose.add((node.id as Node).name as string);
        break;
      }
      case "ObjectPattern":
        // Taking a shader field out of an object gives it nothing.
        for (const part of node.properties as Node[]) stack.push(...(part.type === "ObjectProperty" ? [part.key, part.value] : [part]) as Node[]);
        continue;
      case "ObjectProperty":
        if (!node.computed && SHADER.test(nameOf(node.key as Node))) give(node.value as Node);
        break;
    }
    const key = (node.key ?? node.property) as Node | undefined;
    if (key?.type === "StringLiteral") names.push(key.value as string);
    for (const [field, value] of Object.entries(node)) {
      if (field.endsWith("Comments") || field === "loc" || field === "extra") continue;
      for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === "string") stack.push(child);
    }
  }
  shader ||= passed.some(name => !prose.has(name));
  const words = (shader ? [...names, ...chunks] : names).flatMap(text => text.match(PARAMETER) ?? []);
  return { shader, paint, parameters: new Set(words) };
}

function bare(node: Node): Node {
  while (CAST.test(node.type)) node = node.expression as Node;
  return node;
}

function nameOf(node: Node): string {
  const at = bare(node);
  return String(at.name ?? at.value ?? (at.property ? nameOf(at.property as Node) : ""));
}

/** Text the way the code puts it together. Values it adds become holes, and `rest` holds their code. */
function textOf(node: Node) {
  const joined = node.type === "CallExpression" && nameOf(node.callee as Node) === "join" &&
    ((node.callee as Node).object as Node | undefined)?.type === "ArrayExpression";
  if (!joined && node.type !== "StringLiteral" && node.type !== "TemplateLiteral" && !(node.type === "BinaryExpression" && node.operator === "+")) return;
  const parts: string[] = [], rest: Node[] = [];
  const stack: (Node | string | null)[] = joined
    ? (((node.callee as Node).object as Node).elements as (Node | null)[]).flatMap(part => ["\n", part]).reverse() : [node];
  for (let part = stack.pop(); part !== undefined; part = stack.pop()) {
    if (part === null) continue;
    if (typeof part === "string") parts.push(part);
    else if (part.type === "StringLiteral") parts.push(part.value as string);
    else if (part.type === "BinaryExpression" && part.operator === "+") stack.push(part.right as Node, part.left as Node);
    else if (part.type === "TemplateLiteral") {
      const holes = part.expressions as Node[];
      (part.quasis as { value: { cooked?: string | null; raw: string } }[]).forEach(({ value }, i) => {
        parts.push(value.cooked ?? value.raw, holes[i] ? HOLE : "");
      });
      rest.push(...holes);
    } else { parts.push(HOLE); rest.push(part); }
  }
  return { text: parts.join(""), rest };
}
