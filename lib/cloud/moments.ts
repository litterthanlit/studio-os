import { randomUUID } from "node:crypto";
import { CloudError, digest, exactEdits } from "./edits";
import { isPreviewView } from "./preview-view";
import { validPlayFocus } from "./mark";
import { thumbnail } from "./screen";
import type { CloudRecord } from "./store";
import type { CloudCapture, CloudFrame, CloudOption, CloudRuntime, CloudSession, CloudValue } from "./types";

export const captureLimit = 12;

export function capturedMoments(record: CloudRecord, agent: boolean) {
  if (!agent) return record.captures;
  const s = record.session;
  if (!s.consented || !s.selection || s.dismissed || s.status === "cancelled") return;
  return record.captures?.map((item) => {
    const summary = { ...item };
    delete summary.image;
    delete summary.fullSize;
    delete summary.focus;
    delete summary.view;
    return summary;
  });
}

// Mutate a staged copy only. Check *all* bindings against the same source
// before reserving a renderer, including ranges, steps and duplicate IDs.
export function setValues(option: CloudOption, values: CloudValue[]) {
  const available = new Map(option.controls.map((control) => [control.id, control]));
  let changed = false;
  for (const { id, value } of values) {
    const control = available.get(id);
    if (!control) throw new CloudError("Change each available control at most once.");
    available.delete(id);
    if (control.value !== value) changed = true;
    control.value = value;
  }
  exactEdits(option);
  return changed;
}

export function setRuntime(s: CloudSession, runtime?: CloudRuntime | null) {
  if (runtime === undefined || digest(s.runtime ?? null) === digest(runtime)) return false;
  if (runtime) s.runtime = runtime;
  else delete s.runtime;
  return true;
}

// The base commit and exact edits identify the source bytes. Include the
// bindings and launch consent so a changed recipe cannot impersonate the old one.
function sourceDigest(s: CloudSession, option: CloudOption) {
  return digest([
    s.projectId,
    s.sessionId,
    s.repoKey,
    s.baseSha,
    s.rootPath,
    s.installationId,
    s.plan?.digest,
    s.scope,
    s.selection?.selector,
    s.paths,
    s.route,
    option.id,
    option.edits,
    option.controls,
    ...(option.adaptive ? [option.adaptive] : []),
    exactEdits(option),
  ]);
}

/** Saved separately from undo, precomputed comparison tiles and approval
 * evidence. It takes an explicit removal to discard a moment. */
export async function saveMoment(
  record: CloudRecord,
  frame: CloudFrame,
  name: string | undefined,
  revision: number,
) {
  const s = record.session;
  const option = s.options.find((o) => o.id === s.activeId);
  if (!option || !record.frameDigest) throw new CloudError("Choose an idea before capturing.", 409);
  const image = await thumbnail(frame, true).catch(() => undefined);
  if (!image) throw new CloudError("The preview could not be saved. Rebuild and try again.", 422);
  const item: CloudCapture = {
    id: randomUUID(),
    name: name ?? option.title.slice(0, 64),
    createdAt: Date.now(),
    revision,
    optionId: option.id,
    values: option.controls.map(({ id, value }) => ({ id, value })),
    baseSha: s.baseSha,
    route: s.route,
    theme: s.theme,
    reducedMotion: s.reducedMotion,
    scrollY: frame.scrollY ?? s.scrollY ?? 0,
    ...(s.runtime ? { runtime: { ...s.runtime } } : {}),
    ...(option.adaptive && isPreviewView(s.playView) ? { view: { ...s.playView } } : {}),
    ...(s.playFocus ? { focus: structuredClone(s.playFocus) } : {}),
    sourceDigest: sourceDigest(s, option),
    capture: record.frameDigest,
    fullSize: true,
    image,
  };
  record.captures = [item, ...(record.captures ?? [])];
}

/** Apply an immutable recipe on the staged session only. A fork starts at
 * the saved values without editing either the source option or the capture. */
export function restoreMoment(record: CloudRecord, id: string, fork = false) {
  const item = record.captures?.find((m) => m.id === id);
  const s = record.session;
  const option = s.options.find((o) => o.id === item?.optionId);
  if (
    !item ||
    !option ||
    item.baseSha !== s.baseSha ||
    item.route !== s.route ||
    (item.view !== undefined && (!option.adaptive || !isPreviewView(item.view))) ||
    (item.focus !== undefined && !validPlayFocus(item.focus, option, s.selection)) ||
    item.values.length !== option.controls.length
  )
    throw new CloudError("That capture is unavailable in this session.", 409);
  const target = fork ? structuredClone(option) : option;
  setValues(target, item.values);
  if (sourceDigest(s, target) !== item.sourceDigest)
    throw new CloudError("The source or controls for this capture changed.", 409);
  if (fork) {
    if (s.options.length >= 24) throw new CloudError("Start a new direction for more alternatives.");
    target.id = randomUUID();
    target.title = item.name + " · Variation";
    s.options.push(target);
  }
  s.activeId = target.id;
  s.theme = item.theme;
  s.reducedMotion = item.reducedMotion;
  s.scrollY = item.scrollY;
  s.playView = item.view;
  s.playFocus = item.focus;
  setRuntime(s, item.runtime ?? null);
  return item;
}
