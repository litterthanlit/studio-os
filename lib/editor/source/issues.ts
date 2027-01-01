import { isBuiltin } from "node:module";
import type { Program } from "@babel/types";

// Only fixed codes may cross the VM boundary. Never send a compiler error,
// stack, path or project-provided message to the owner.
export const issues = {
  async: "This component waits for data on the Next.js server. Choose a component that displays the data in the browser.",
  server: "This component uses code that can only run on the server. Choose a component that runs in the browser.",
  styles: "Tailwind styles are missing. Studio couldn’t run this Turbopack CSS rule offline. Use the standard @tailwindcss/turbopack rule or PostCSS.",
  font: "This font isn’t available offline. Use a local font file or a supported Fontsource family with literal options.",
  empty: "This export has no editable JSX. Choose the component that draws the visible elements.",
  packages: "This component needs packages Studio left out of a quick install.",
  build: "Couldn’t bundle this component offline. Check its imports, path aliases and PostCSS configuration.",
};
export type Issue = keyof typeof issues;
export class ComponentIssue extends Error {
  constructor(readonly issue: Issue) {
    super(issues[issue]);
  }
}

export const serverImport = (name: string) => isBuiltin(name) || /^(?:server-only|next\/(?:headers|server|cache|after|og))(?:\.js)?$/.test(name);

export function serverModule(program: Program) {
  return program.directives.some(d => d.value.value === "use server") || program.body.some(node => {
    if (node.type === "ImportDeclaration") {
      if (node.importKind === "type" || (node.specifiers.length && node.specifiers.every(s => s.type === "ImportSpecifier" && s.importKind === "type"))) return false;
      return serverImport(node.source.value);
    }
    return (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") &&
      node.exportKind !== "type" && node.source && serverImport(node.source.value);
  });
}
