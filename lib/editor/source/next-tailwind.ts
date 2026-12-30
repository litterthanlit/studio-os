import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { ComponentIssue } from "./issues";

const loader = "@tailwindcss/turbopack";

// Read only the static *.css rule. Never import next.config or dispatch a
// project-specified chain of webpack loaders.
function field(node: Node | undefined, name: string) {
  if (node?.type !== "ObjectExpression") return;
  for (const prop of node.properties.toReversed()) {
    if (prop.type === "SpreadElement" || prop.computed) return;
    const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "StringLiteral" ? prop.key.value : "";
    if (key === name) return prop.type === "ObjectProperty" ? prop.value : undefined;
  }
}

export function tailwindRule(source: string) {
  if (!source.includes(loader)) return false;
  const body = parse(source, { sourceType: "unambiguous", plugins: ["typescript"] }).program.body;
  const constants = new Map<string, Node>();
  let config: Node | undefined;
  for (const statement of body) {
    if (statement.type === "VariableDeclaration" && statement.kind === "const") {
      for (const { id, init } of statement.declarations)
        if (id.type === "Identifier" && init) constants.set(id.name, init);
    }
    if (statement.type === "ExportDefaultDeclaration") config = statement.declaration;
    if (statement.type === "ExpressionStatement" && statement.expression.type === "AssignmentExpression") {
      const { left, right, operator } = statement.expression;
      if (operator === "=" && left.type === "MemberExpression" && !left.computed &&
        left.object.type === "Identifier" && left.object.name === "module" &&
        left.property.type === "Identifier" && left.property.name === "exports") config = right;
    }
  }
  if (config?.type === "Identifier") config = constants.get(config.name);
  if (config?.type === "TSSatisfiesExpression" || config?.type === "TSAsExpression") config = config.expression;
  const rule = field(field(field(config, "turbopack"), "rules"), "*.css");
  const loaders = field(rule, "loaders");
  const as = field(rule, "as");
  return rule?.type === "ObjectExpression" && rule.properties.length === (as ? 2 : 1) &&
    (!as || (as.type === "StringLiteral" && as.value === "*.css")) &&
    loaders?.type === "ArrayExpression" && loaders.elements.length === 1 &&
    loaders.elements[0]?.type === "StringLiteral" && loaders.elements[0].value === loader;
}

export function nextTailwind(folder: string) {
  const config = ["js", "mjs", "ts", "mts"].map(ext => join(folder, "next.config." + ext)).find(existsSync);
  if (!config) return;
  const source = readFileSync(config, "utf8");
  if (!source.includes(loader)) return;
  try {
    if (tailwindRule(source)) {
      // The app's pinned loader runs after network isolation, just like
      // PostCSS. A one-shot build has no file watcher to register with.
      const compile = createRequire(config)(loader);
      return async (code: string, id: string) => {
        let css: string | undefined;
        await compile.call({
          resourcePath: id, resource: id, getOptions: () => ({}),
          addDependency() {}, addContextDependency() {},
          async: () => (error: unknown, result: string) => {
            if (error) throw error;
            css = result;
          },
        }, code);
        if (typeof css !== "string") throw new ComponentIssue("styles");
        return { code: css, map: null };
      };
    }
  } catch { /* Only a fixed issue code crosses the sandbox boundary. */ }
  throw new ComponentIssue("styles");
}
