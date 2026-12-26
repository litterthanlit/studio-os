import { cellsOf } from "../../packages/instrument/src/control";
import { applyEdits, CloudError, digest, exactEdits } from "./edits";
import type { CloudOption, CloudSession, RenderInput } from "./types";

// Presentation only. Never persist surrounding source in the draft, history,
// MCP result or approval. Keep the full exact replacement separately.
export function reviewContext(files: RenderInput["files"], s: CloudSession, option: CloudOption) {
  const draft = s.draft!;
  if (digest(exactEdits(option)) !== digest(draft.edits))
    throw new CloudError("This draft has changed.", 409);
  applyEdits(files, s, draft.edits); // Check scope, unique matches, bytes and overlap.
  const recipe = option.adaptive;
  return draft.edits.map(({ path, find }, i) => {
    const source = Buffer.from(files[path]).toString("utf8");
    const start = source.indexOf(find);
    const end = start + find.length;
    const before = source.slice(0, start);
    const left = before.slice(-360).split("\n").slice(-4).join("\n");
    const right = source.slice(end, end + 360).split("\n").slice(0, 4).join("\n");
    const ids = recipe ? recipe.sheet.controls.filter(c => c.parts.flatMap(cellsOf).some(id =>
      recipe.cells.some(cell => cell.id === id && cell.start >= start && cell.end <= end &&
        (s.rootPath ? s.rootPath + "/" + cell.file : cell.file) === path)
    )).map(c => c.id) : option.controls.filter(c => option.edits[i].replace.includes("{{" + c.id + "}}")).map(c => c.id);
    return { line: before.split("\n").length, left, right, ids };
  });
}
