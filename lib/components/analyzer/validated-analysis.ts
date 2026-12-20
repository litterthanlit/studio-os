import { z } from "zod";
import { STATIC_ANALYZER_VERSION } from "./types";

// Only descriptive metadata crosses the worker boundary. The API derives all
// usage files, scopes, approval state and patch targets from the pinned catalog.
const name = z
  .string()
  .min(1)
  .max(160)
  .refine((v) => !["__proto__", "prototype", "constructor"].includes(v));
const path = z
  .string()
  .min(1)
  .max(800)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\\0\r\n]+$/);
const options = z.array(z.string().max(512)).max(256);
const text = z.string().max(4096);
const evidence = z.object({
  filePath: path,
  line: z.number().int().positive(),
  snippet: text.optional(),
});
const prop = z
  .object({
    id: z.string(),
    name,
    label: text,
    category: z.enum([
      "props",
      "slots",
      "layout",
      "styling",
      "tokens",
      "breakpoints",
      "states",
      "motion",
      "behavior",
    ]),
    status: z.enum([
      "editable",
      "inherited",
      "preview-only",
      "requires-code",
      "unresolved",
    ]),
    widget: z.enum(["range", "number", "toggle", "select", "color", "text"]),
    nativeUnit: text,
    min: z.number().optional(),
    max: z.number().optional(),
    step: z.number().optional(),
    options: options.optional(),
    defaultValue: z.union([z.number(), z.boolean(), text]).optional(),
    hasExplicitDefault: z.boolean(),
    evidence,
    capabilities: z.object({
      reasons: z.object({
        preview: text.optional(),
        patch: text.optional(),
        verify: text.optional(),
      }),
    }),
  })
  .refine(
    (p) => p.id === (p.category === "slots" ? "slot:" : "prop:") + p.name,
  );

const values = z.record(name, z.string().max(512).nullable());
const apply = z.discriminatedUnion("mechanism", [
  z.object({
    mechanism: z.literal("class"),
    target: z.enum(["html", "body", "container"]),
    valueToClass: values,
  }),
  z.object({
    mechanism: z.literal("data-attribute"),
    target: z.enum(["html", "container"]),
    attributeName: name.regex(/^data-[\w-]+$/),
    valueToAttribute: values,
  }),
  z.object({
    mechanism: z.literal("attribute"),
    target: z.enum(["html", "container"]),
    attributeName: z.string().regex(/^dir$/),
    valueToAttribute: values,
  }),
  z.object({
    mechanism: z.literal("provider"),
    providerName: name,
    hookName: name.optional(),
    importPath: text.optional(),
    propName: name.optional(),
    confidence: z.enum(["certain", "uncertain"]),
  }),
]);
const context = z
  .object({
    key: name,
    label: text,
    options,
    apply,
    mechanism: z.enum(["class", "data-attribute", "attribute", "provider"]),
    evidence: z.array(evidence).max(64),
    runtimeEffectVerified: z.literal(false),
    supportedByCurrentPreviewRenderer: z.boolean(),
    note: text.optional(),
  })
  .refine((c) => c.mechanism === c.apply.mechanism);

export const inventoryAnalysis = z.object({
  analyzerVersion: z
    .string()
    .refine((v): boolean => v === STATIC_ANALYZER_VERSION),
  repoKey: text,
  commitSha: text,
  packageRoot: text,
  modulePath: path,
  exportName: name,
  returnsNullOnly: z.boolean().optional(),
  props: z
    .array(prop)
    .max(256)
    .refine((a) => new Set(a.map((p) => p.id)).size === a.length),
  contexts: z.array(context).max(64),
  styleImports: z
    .array(
      z.object({
        kind: z.enum(["css-module", "stylesheet"]),
        supportedByCurrentPreviewRenderer: z.boolean(),
      }),
    )
    .max(128),
  diagnostics: z
    .array(
      z.object({
        code: name,
        severity: z.enum(["error", "warning", "info"]),
        message: text,
      }),
    )
    .max(256),
});
export type InventoryAnalysis = z.infer<typeof inventoryAnalysis>;
