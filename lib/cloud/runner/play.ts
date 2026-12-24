import { CloudError } from "../edits";
import { prepareInstrument } from "../instrument";
import type { InstrumentProgram } from "../instrument";
import { layoutOptionForSource, validateLayoutLive } from "../layout-live/validate";
import type { LiveSurface } from "../live";
import type { CloudFrame, RenderInput } from "../types";
import type { LayoutRequest } from "./sandbox";

const unsupported = () => new CloudError(
  "This idea needs a source render. Use the regular sliders or ask your agent for a bound CSS or scene control.", 422,
);

function artwork(input: RenderInput) {
  const { option, before, pressSelector, rootPath, route } = input;
  if (!option?.controls.length || !before || pressSelector) throw unsupported();
  const paths = [...new Set(option.edits.map(edit => edit.path))];
  const program = prepareInstrument(before, { rootPath, route, paths, activeId: option.id, options: [option] });
  if (!program) return;
  const scene = route.startsWith("/_studio/scene/");
  const optedIn = scene || route.startsWith("/_studio/static/") ||
    paths.some(path => /(?:^|\/)studio\.live\.js$/.test(path));
  const allowed = new Set(option.controls.map(control => control.id));
  if (!optedIn || !program.controls.length || program.controls.some(id => !allowed.has(id)) ||
      (!scene && !program.canvasSelector)) throw unsupported();
  return program;
}

function checkArtwork(program: InstrumentProgram, frame: CloudFrame, route: string) {
  const selector = route.startsWith("/_studio/scene/") ? "#studio-shader" : program.canvasSelector;
  // A small illustration, scrolled viewport or cropped layout cannot stand
  // in for a live screen. The normal renderer can still handle these cases.
  if (frame.scrollY || !frame.targets.some(t => t.selector === selector && t.x === 0 && t.y === 0 &&
        t.width === frame.width && t.height === frame.height)) throw unsupported();
}

/** Reuse only owner-authenticated, byte-matched source and frame pairs.
 * CSS still needs an extraction pass. Verification never invokes this path. */
export function attachArtwork(input: RenderInput, frame: CloudFrame, receive: (surface: LiveSurface) => void) {
  const program = artwork(input);
  if (!program) return false;
  checkArtwork(program, frame, input.route);
  const live: LiveSurface = { kind: "instrument", program };
  if (Buffer.byteLength(JSON.stringify(live)) > 2_400_000) throw unsupported();
  receive(live);
  return true;
}

// Only payloads derived from the exact selected option can leave in the owner
// response. No URL, script, selector, or frame can be supplied by the caller.
export async function playInSandbox(
  input: RenderInput,
  render: (layout?: LayoutRequest) => Promise<CloudFrame>,
  receive: (surface: LiveSurface) => void,
): Promise<CloudFrame> {
  const { option, route } = input;
  if (!option) throw unsupported();
  const program = artwork(input);
  const allowed = new Set(option.controls.map(control => control.id));
  let live: LiveSurface | undefined;
  let frame: CloudFrame;
  if (program) {
    frame = await render();
    checkArtwork(program, frame, route);
    live = { kind: "instrument", program };
  } else {
    if (route.startsWith("/_studio/scene/")) throw unsupported();
    const expanded = layoutOptionForSource(input.files, option);
    let raw: unknown;
    frame = await render({ option: expanded, receive: data => { raw = data; } });
    const layout = validateLayoutLive(raw, expanded);
    if (!layout || layout.scrollY !== (frame.scrollY ?? 0) || layout.width !== frame.width ||
        layout.height !== frame.height || !layout.ids.length || layout.ids.some(id => !allowed.has(id))) {
      throw unsupported();
    }
    live = { kind: "layout", layout };
  }
  if (Buffer.byteLength(JSON.stringify(live)) > 2_400_000) throw unsupported();
  receive(live);
  return frame;
}
