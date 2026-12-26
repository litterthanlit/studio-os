import { randomUUID } from "node:crypto";
import { cellsOf } from "../../packages/instrument/src/control";
import { CloudError, digest } from "./edits";
import { markBounds, markTarget, validPlayControls, visiblePin } from "./mark";
import type { CloudFrame, CloudOption, CloudSession, PlayAnnotation, ResolvePin } from "./types";

function context(session: CloudSession) {
  return digest([session.route, session.scope, session.selection?.selector, session.paths]);
}

export function sharesSelection(session: CloudSession) {
  return session.consented && !!session.selection && session.paths.length > 0 &&
    !session.dismissed && session.status !== "cancelled";
}

export function agentPins(session: CloudSession) {
  if (!sharesSelection(session)) return [];
  const key = context(session);
  return session.annotations?.filter(pin => pin.context === key) ?? [];
}

export function currentRequests(session: CloudSession, capture?: string) {
  if (!capture || session.draft || session.approval ||
      !["ready", "waiting_for_agent"].includes(session.status)) return [];
  return agentPins(session).filter(pin => !pin.resolved && visiblePin(pin, session, capture));
}

/** Match only the play controls the owner shared, on an authorized file read.
 * Offsets use the same UTF-16 indices as the source window. Keep source
 * locations out of pin search and status responses. */
export function pointedBindings(session: CloudSession, capture: string | undefined, path: string, source: string) {
  const active = session.options.find(o => o.id === session.activeId);
  if (!active) return [];
  const shared = new Set(currentRequests(session, capture).flatMap(p => p.controlIds ?? []));
  if (!shared.size) return [];
  const recipe = active.adaptive;
  if (!recipe) return active.edits.filter(edit => edit.path === path).flatMap(({ find, replace }) => {
    const start = source.indexOf(find);
    if (start < 0 || source.lastIndexOf(find) !== start) return [];
    return [...shared].filter(id => replace.includes("{{" + id + "}}"))
      .map(controlId => ({ controlId, start, end: start + find.length }));
  });
  const cells = new Map(recipe.cells.map(c => [c.id, c]));
  return recipe.sheet.controls.filter(c => shared.has(c.id)).flatMap(c =>
    c.parts.flatMap(cellsOf).flatMap(id => {
      const cell = cells.get(id);
      if (!cell || (session.rootPath ? session.rootPath + "/" + cell.file : cell.file) !== path ||
          source.slice(cell.start, cell.end) !== cell.text) return [];
      return [{ controlId: c.id, start: cell.start, end: cell.end }];
    }));
}

/** Source binding tables belong to the runner. Only Play gets its validated
 * client-side controls. Summaries, agent jobs and ordinary reads omit them. */
export function withoutRecipes(session: CloudSession): CloudSession {
  if (!session.options.some(o => o.adaptive)) return session;
  return { ...session, options: session.options.map(option => {
    if (!option.adaptive) return option;
    const copy = { ...option };
    delete copy.adaptive;
    return copy;
  }) };
}

export function withSharedPins(session: CloudSession) {
  const shared = { ...session };
  delete shared.suggestedDrawing;
  delete shared.playPath;
  delete shared.playFocus;
  delete shared.playView;
  shared.availablePaths = [];
  if (session.annotations) shared.annotations = agentPins(session);
  if (!sharesSelection(session)) {
    delete shared.selection;
    delete shared.draft;
    delete shared.runtime;
    delete shared.layout;
    shared.options = [];
    shared.paths = [];
    shared.notes = [];
    shared.activeId = null;
  } else if (session.selection?.path && !session.paths.includes(session.selection.path)) {
    shared.selection = { ...session.selection };
    delete shared.selection.path;
  }
  return withoutRecipes(shared);
}

type PinInput = PlayAnnotation & { section?: string; play?: true };

export function validatePin(
  session: CloudSession, frame: CloudFrame, { mark, text, section, controlIds }: PinInput,
) {
  const { kind, points } = mark;
  const bounds = markBounds(mark);
  const { width, height } = frame;
  if (!session.selection || !session.paths.length || session.draft || session.dismissed ||
    session.status === "cancelled") throw new CloudError("Confirm the current selection before adding a pin.", 409);
  if (!text.trim() || text.length > 500) throw new CloudError("Enter a note of up to 500 characters.");
  if (points.some(([x, y]) => x >= width || y >= height) ||
    (kind === "pin" ? points.length !== 1 : (!bounds.width || !bounds.height ||
      (kind === "box" ? points.length !== 2 : points.length < 3))))
    throw new CloudError("Choose a point or draw a region within this screen.");
  const option = session.options.find(o => o.id === session.activeId);
  if (section && !option?.edits.some(edit => edit.section === section))
    throw new CloudError("Choose a section of the current idea.", 409);
  if (controlIds && !validPlayControls(option, controlIds))
    throw new CloudError("Choose controls from the current Play idea.", 409);
  if ((session.annotations?.length ?? 0) >= 24) throw new CloudError("Remove a pin before adding another.", 413);
  return { option, bounds };
}

export function addPin(session: CloudSession, frame: CloudFrame, capture: string, input: PinInput) {
  const { option, bounds } = validatePin(session, frame, input);
  const { mark, text, section, controlIds } = input;
  const { width, height } = frame;
  const measured = markTarget(frame, mark);
  const target = measured && (session.scope === "screen" || measured.selector === session.selection?.selector)
    ? { ...measured } : undefined;
  if (target?.path && !session.paths.includes(target.path)) delete target.path;
  const pins = session.annotations ??= [];
  pins.push({
    id: randomUUID(), number: (pins.at(-1)?.number ?? 0) + 1,
    ...mark, bounds, text: text.trim(), section, target,
    ...((input.play || controlIds) && option ? {
      controlIds, values: option.controls.map(({ id, value }) => ({ id, value })),
      ...(session.runtime ? { runtime: { ...session.runtime } } : {}),
    } : {}),
    route: session.route, theme: session.theme, reducedMotion: session.reducedMotion,
    viewport: { width, height, scrollY: frame.scrollY ?? 0 },
    optionId: session.activeId, revision: session.revision, capture, context: context(session),
  });
  session.status = "waiting_for_agent";
}

// An agent can address an open pin only by proposing a new option in this same
// transaction. This is a link to a proposal, never a choice or an approval.
export function resolveSubmittedPins(
  session: CloudSession, resolutions: ResolvePin[] | undefined, submitted: CloudOption[], capture?: string,
) {
  if (!resolutions?.length) return;
  const pins = agentPins(session);
  for (const { id, optionId } of resolutions) {
    const pin = pins.find(item => item.id === id);
    if (!pin || pin.resolved || !submitted.some(o => o.id === optionId))
      throw new CloudError("Use an open pin and an idea in this submission.", 409);
    if (pin.values && !visiblePin(pin, session, capture))
      throw new CloudError("The owner changed this Play idea. Inspect the latest controls.", 409);
    pin.resolved = { by: "agent", optionId };
  }
}

export function pinNotes(session: CloudSession) {
  return agentPins(session)
    .filter(p => p.optionId === session.activeId || p.resolved?.optionId === session.activeId)
    .map(p => `Pin ${p.number} (${p.bounds.x}, ${p.bounds.y + p.viewport.scrollY}) ${p.text}`)
    .join("\n");
}

// Only geometry from the validated gesture is interpolated. No repository or
// user text enters SVG. The unmarked verification PNG stays unchanged.
export async function markedScreen(session: CloudSession, frame: CloudFrame, capture: string) {
  const pins = agentPins(session).filter(p => !p.resolved && visiblePin(p, session, capture));
  if (!pins.length) throw new CloudError("No open pins on this render. Inspect the latest session.", 409);
  const { width, height } = frame;
  const svg = pins.map(({ kind, points, bounds, number }) => {
    const { x, y, width: w, height: h } = bounds;
    const shape = kind === "pin" ? `<circle cx="${x}" cy="${y}" r="6"/>` :
      kind === "box" ? `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>` :
      `<polygon points="${points.map(p => p.join(",")).join(" ")}"/>`;
    const cx = Math.max(16, Math.min(width - 16, points[0][0] + 14));
    const cy = Math.max(16, Math.min(height - 16, points[0][1] - 14));
    return `<g stroke="white" stroke-width="5" fill="none">${shape}</g>
      <g stroke="#4842ed" stroke-width="3" fill="#4842ed" fill-opacity="0.16">${shape}</g>
      <circle cx="${cx}" cy="${cy}" r="14" fill="#4842ed" stroke="white" stroke-width="2"/>
      <text x="${cx}" y="${cy + 5}" text-anchor="middle" fill="white" font-size="15" font-family="sans-serif">${number}</text>`;
  }).join("");
  const image = Buffer.from(frame.image.split(",")[1], "base64");
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`);
  const sharp = (await import("sharp")).default;
  const result = await sharp(image, { limitInputPixels: 1280 * 800 }).composite([{ input: overlay }]).png().toBuffer();
  return "data:image/png;base64," + result.toString("base64");
}
