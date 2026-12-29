import { tokenizer } from "acorn";
import { applyEdits, exactEdits } from "../edits";
import type { CloudOption, CloudSession, RenderInput } from "../types";

export type InstrumentSession = Pick<CloudSession, "rootPath" | "route" | "paths" | "activeId" | "options">;
export type Files = RenderInput["files"];

export function unsupported(): never {
  throw new Error("Unsupported live instrument");
}

// Each location gets its own identifier. A literal inside comment text, a string,
// a sibling preset or a type annotation must never masquerade as a working knob.
const marker = "__studio_slot_";
export function bindOption(files: Files, session: InstrumentSession, option?: CloudOption) {
  const keys: string[] = [];
  const bound = new Set<number>();
  const edits =
    option?.edits.map((edit) => {
      if (edit.replace.includes(marker) || Buffer.from(files[edit.path] ?? []).includes(marker)) unsupported();
      const replace = edit.replace.replace(/\{\{([A-Za-z0-9_-]+)\}\}/g, (_, key: string) => {
        if (keys.length >= 64) unsupported();
        return marker + (keys.push(key) - 1);
      });
      return { ...edit, replace };
    }) ?? [];
  const exact = option ? applyEdits(files, session, exactEdits(option)) : files;
  const marked = edits.length ? applyEdits(files, session, edits) : files;
  return {
    exact,
    marked,
    controls: option?.controls.map((c) => c.id) ?? [],
    bind(expression: string) {
      let result = "";
      let start = 0;
      for (const token of tokenizer(expression, { ecmaVersion: "latest" })) {
        if (token.type.label !== "name" || !expression.startsWith(marker, token.start)) continue;
        const id = Number(expression.slice(token.start + marker.length, token.end));
        if (expression.slice(token.start, token.end) !== marker + id || !keys[id] || bound.has(id)) unsupported();
        bound.add(id);
        result += expression.slice(start, token.start) + "(__studioValues[" + JSON.stringify(keys[id]) + "])";
        start = token.end;
      }
      return result + expression.slice(start);
    },
    complete: () => keys.length === bound.size,
  };
}

export type Binding = ReturnType<typeof bindOption>;
