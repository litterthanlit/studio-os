import type { RenderInput } from "../types";
import { mountProgram, mountSelector } from "./mount";
import type { InstrumentProgram } from "./types";
import { bindOption, type Files, type InstrumentSession } from "./bindings";
import { sceneProgram } from "./scene";
import { canvasProgram } from "./canvas";
export type { InstrumentProgram } from "./types";

// The caller authenticates the owner, checks fresh consent + link, and supplies
// pinned originals. The result is untrusted worker code, never editor content.
export function prepareInstrument(files: Files, session: InstrumentSession): InstrumentProgram | null {
  try {
    const option = session.options.find((o) => o.id === session.activeId);
    if (session.activeId !== null && !option) return null;
    const binding = bindOption(files, session, option);
    const program = session.route.startsWith("/_studio/scene/")
      ? sceneProgram(binding, session, files)
      : session.route.startsWith("/_studio/static/")
        ? canvasProgram(binding, session)
        : mountProgram(binding, session, files);
    if (!program || !binding.complete() || Buffer.byteLength(program.source) > 1_200_000) return null;
    return program;
  } catch {
    // Stay on the private cloud renderer for unsupported sources and runtimes.
    return null;
  }
}
export { suggestInstrument } from "./suggest";

type Candidate = Pick<RenderInput, "files" | "rootPath" | "route" | "option">;
/** Use only edited pinned bytes for fresh, noninteractive replay. */
export function seekableCanvas({ files, rootPath, route, option }: Candidate): string | null {
  if (!option?.controls.length || !option.edits.length) return null;
  const paths = [...new Set(option.edits.map((e) => e.path))];
  try {
    if (route.startsWith("/_studio/scene/")) {
      const session = { rootPath, route, paths, activeId: null, options: [] };
      return prepareInstrument(files, session)?.isSeekable ? "#studio-shader" : null;
    }
    return mountSelector(files, { rootPath, route, paths }, option);
  } catch {
    return null;
  }
}

export function seekableInstrument(input: Candidate) {
  return !!seekableCanvas(input);
}
