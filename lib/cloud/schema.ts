import { z } from "zod";
import { isPreviewView } from "./preview-view";
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/);
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().trim().min(1).max(2048);
const base = {
  projectId: z.string().min(1).max(128),
  sessionId: id.optional(),
  revision: z.number().int().nonnegative().optional(),
};
const path = z.string().min(1).max(512);
const control = z.strictObject({
  id,
  label: z.string().trim().min(1).max(60),
  min: z.number().min(-10000),
  max: z.number().max(10000),
  step: z.number().min(0.0001).max(10000),
  value: z.number(),
  unit: z.enum(["scale", "px", "ms", "%", "deg", "number"]),
});
// A standalone document is a Git path, never a URL passed to Chromium.
// The runner also checks the resolved path inside the selected project.
const route = z.union([
  z.string().max(256).regex(/^\/(?!\/)[\w/.-]*$/),
  z.string().max("/_studio/static/".length + 512)
    .regex(/^\/_studio\/static\/[\w@()[\] .\/-]+\.html$/i),
]).optional();
const section = z.string().trim().min(1).max(60);
const markPixel = z.number().int().min(0).max(40_000);
const point = z.tuple([markPixel, markPixel]);
const mark = z.strictObject({
  kind: z.enum(["pin", "box", "lasso"]),
  points: z.array(point).min(1).max(64),
});
const annotation = z.strictObject({ mark, text: text.max(500), controlIds: z.array(id).min(1).max(8).optional() });
const focus = z.strictObject({ point: point.optional(), axes: z.array(id).min(1).max(2) }).nullish();
export const resolvePinsSchema = z.array(z.strictObject({ id, optionId: id })).min(1).max(24).optional();
const edit = z.strictObject({
  section: section.optional(),
  path,
  find: z.string().min(1).max(12_000),
  replace: z.string().max(12_000),
});
const option = z.strictObject({
  id,
  title: z.string().trim().min(1).max(100),
  summary: text,
  edits: z.array(edit).min(1).max(8),
  controls: z.array(control).max(8),
});
export const compositionSchema = option.partial({ edits: true, controls: true }).extend({
  baseId: id,
  variation: z.strictObject({
    captureId: id.optional(),
    values: z.array(z.strictObject({ id, value: z.number().finite() })).max(8).describe(
      "Only the values to change. Use [] with guides to keep the owner's exact settings.",
    ),
    guides: z.array(z.strictObject({
      id,
      label: z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} '&·+./()-]*$/u),
      min: z.number().min(-1).lt(0).optional(),
      max: z.number().gt(0).max(1).optional(),
    })).min(1).max(8).optional().describe(
      "On this variation only, name verified controls for their visible effects. Optionally narrow their current range in steps of 0.001 around zero and the proposed value.",
    ),
  }).optional(),
  take: z.array(z.strictObject({ optionId: id, section })).min(1).max(8).optional(),
});
const coordinate = z.number().int().min(-100_000).max(100_000);
const position = z.strictObject({ optionId: id.nullable(), x: coordinate, y: coordinate });
const values = z.array(z.strictObject({ id, value: z.number().finite() })).max(8);
const view = z.strictObject({ x: z.number(), y: z.number(), scale: z.number() }).refine(isPreviewView).optional();
const runtime = z.strictObject({
  timeMs: z.number().int().min(0).max(86_400_000),
  seed: z.number().int().min(0).max(0xffffffff).optional(),
}).nullish();
const schema = z.discriminatedUnion("action", [
  z.strictObject({
    ...base,
    action: z.literal("open"),
    taskId: id,
    intent: text,
    route,
    legacyCapture: z.literal(true).optional(),
    explicit: z.boolean().optional(),
    visual: z.boolean().optional(),
  }),
  z.strictObject({
    ...base, action: z.literal("discover"), taskId: id, resume: z.boolean().optional(),
    route, captureName: z.string().trim().min(1).max(64).optional(),
    pointed: z.strictObject({ route, pinNumber: z.number().int().positive().optional() }).optional(),
  }),
  z.strictObject({ ...base, action: z.literal("check"), taskId: id }),
  z.strictObject({ ...base, action: z.literal("status"), observedError: z.boolean().optional() }),
  z.strictObject({ ...base, action: z.literal("resume"), pinId: id.optional() }),
  z.strictObject({ ...base, action: z.enum(["plan", "render", "review_context", "keep", "undo", "redo", "dismiss", "cancel"]) }),
  z.strictObject({ ...base, action: z.literal("play"), confirmPath: path.optional() }),
  z.strictObject({ ...base, action: z.literal("discover_controls") }),
  z.strictObject({ ...base, action: z.literal("note"), text }),
  z.strictObject({ ...base, action: z.literal("annotate"), ...annotation.shape, section: section.optional() }),
  z.strictObject({ ...base, action: z.literal("pin_status"), id, state: z.enum(["open", "resolved", "remove"]) }),
  z.strictObject({ ...base, action: z.literal("consent"), digest: hex }),
  z.strictObject({
    ...base,
    action: z.literal("select"),
    mark: mark.optional(),
    selector: z.string().min(1).max(1024),
    intent: text.optional(),
    paths: z.array(path).min(1).max(8),
    scope: z.enum(["component", "instance", "screen"]),
  }),
  z.strictObject({
    ...base,
    action: z.literal("preference"),
    preference: z.enum(["visual", "manual", "always"]),
  }),
  z.strictObject({
    ...base,
    action: z.literal("view"),
    scrollY: z.number().int().min(0).max(40000).optional(),
    route,
    theme: z.enum(["light", "dark"]).optional(),
    reducedMotion: z.boolean().optional(),
  }),
  z.strictObject({ ...base, action: z.literal("submit"), options: z.array(option).min(1).max(3), resolvePins: resolvePinsSchema }),
  z.strictObject({ ...base, action: z.literal("compose"), composition: compositionSchema, resolvePins: resolvePinsSchema }),
  z.strictObject({
    ...base, action: z.literal("arrange"),
    change: z.union([
      z.strictObject({ order: z.array(id).min(1).max(24) }),
      z.strictObject({ position }),
      z.strictObject({ reset: z.literal(true) }),
    ]),
  }),
  z.strictObject({ ...base, action: z.literal("source"), path, offset: z.number().int().min(0).optional() }),
  z.strictObject({ ...base, action: z.literal("screen"), markup: z.boolean().optional() }),
  z.strictObject({ ...base, action: z.literal("mix"), optionId: id, section }),
  z.strictObject({ ...base, action: z.literal("switch"), optionId: id.nullable() }),
  z.strictObject({ ...base, action: z.literal("tune"), controlId: id, value: z.number() }),
  z.strictObject({ ...base, action: z.literal("tune_many"), saveId: z.uuid().optional(), values, runtime, view, focus, annotation: annotation.optional() }),
  z.strictObject({
    ...base, action: z.literal("capture"), saveId: z.uuid().optional(), name: z.string().trim().min(1).max(64).optional(),
    values: values.optional(), runtime, view, focus,
  }),
  z.strictObject({ ...base, action: z.literal("restore_capture"), id, fork: z.boolean().optional() }),
  z.strictObject({ ...base, action: z.literal("capture_image"), id }),
  z.strictObject({ ...base, action: z.literal("remove_capture"), id }),
  z.strictObject({
    ...base,
    action: z.literal("approve"),
    digest: hex,
    reason: z.string().trim().max(2000).optional(),
  }),
]);

export { option as cloudOptionSchema, route as cloudRouteSchema, schema };
