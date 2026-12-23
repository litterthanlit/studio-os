import { z } from "zod";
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
const option = z.strictObject({
  id,
  title: z.string().trim().min(1).max(100),
  summary: text,
  edits: z
    .array(z.strictObject({ path, find: z.string().min(1).max(12_000), replace: z.string().max(12_000) }))
    .min(1)
    .max(8),
  controls: z.array(control).max(8),
});
const schema = z.discriminatedUnion("action", [
  z.strictObject({
    ...base,
    action: z.literal("open"),
    taskId: id,
    intent: text,
    explicit: z.boolean().optional(),
    visual: z.boolean().optional(),
  }),
  z.strictObject({ ...base, action: z.literal("discover"), taskId: id, resume: z.boolean().optional() }),
  z.strictObject({
    ...base,
    action: z.enum(["status", "resume", "plan", "render", "keep", "undo", "redo", "dismiss", "cancel"]),
  }),
  z.strictObject({ ...base, action: z.literal("note"), text }),
  z.strictObject({ ...base, action: z.literal("consent"), digest: hex }),
  z.strictObject({
    ...base,
    action: z.literal("select"),
    selector: z.string().min(1).max(1024),
    paths: z.array(path).min(1).max(4),
    scope: z.enum(["component", "instance"]),
  }),
  z.strictObject({
    ...base,
    action: z.literal("preference"),
    preference: z.enum(["visual", "manual", "always"]),
  }),
  z.strictObject({
    ...base,
    action: z.literal("view"),
    route: z
      .string()
      .max(256)
      .regex(/^\/(?!\/)(?:[\w/.-])*$/)
      .optional(),
    theme: z.enum(["light", "dark"]).optional(),
    reducedMotion: z.boolean().optional(),
  }),
  z.strictObject({ ...base, action: z.literal("submit"), options: z.array(option).min(1).max(3) }),
  z.strictObject({ ...base, action: z.literal("switch"), optionId: id.nullable() }),
  z.strictObject({ ...base, action: z.literal("tune"), controlId: id, value: z.number() }),
  z.strictObject({
    ...base,
    action: z.literal("approve"),
    digest: hex,
    reason: z.string().trim().max(2000).optional(),
  }),
]);

export { option as cloudOptionSchema, schema };
