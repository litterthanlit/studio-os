import { z } from "zod";

export const FIXTURE_SCHEMA_VERSION = "live-component-fixture/v1" as const;

/**
 * Repository-specific control descriptor kept strictly in fixture data
 * so the verifier engine stays completely repo-agnostic.
 */
export const FixtureControlSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  /** CSS selector targeting the interactive element inside the rendered fixture page. */
  selector: z.string().min(1),
  /**
   * Optional route or hash fragment (e.g. "/verifier.html#profile" or "#profile") where this control
   * is mounted. Allows one fixture to verify protected consumers on separate pages/views.
   */
  route: z.string().min(1).optional(),
  /** Optional selector targeting the element whose transform/CSS style changes (defaults to `selector`). */
  styleTargetSelector: z.string().min(1).optional(),
  /**
   * Optional selector for a deterministic activation counter element (textContent parsed as integer)
   * or data-activation-count attribute on `selector`.
   */
  activationCounterSelector: z.string().min(1).optional(),
  /** Optional click/press coordinates offset if a specific sub-region of the control should be pressed. */
  pressOffset: z
    .object({
      xRatio: z.number().min(0).max(1),
      yRatio: z.number().min(0).max(1),
    })
    .optional(),
});
export type FixtureControl = z.infer<typeof FixtureControlSchema>;

export const FixtureBuildConfigSchema = z.object({
  /** Working subdirectory inside the clean candidate workspace where the build runs (default "."). */
  workingDir: z.string().default("."),
  /** Shell command to build the production static bundle cleanly (no preview overrides). */
  buildCommand: z.string().min(1),
  /** Relative path to the built static output directory (e.g., "dist"). */
  distDir: z.string().min(1),
  /** Relative entry HTML file inside `distDir` (default "index.html"). */
  entryFile: z.string().default("index.html"),
  /** Optional list of preview-override file paths or globs to strip/reject before building. */
  forbiddenPreviewFiles: z.array(z.string()).default([]),
  /** Environment variables explicitly stripped before building to guarantee preview overrides cannot leak. */
  stripEnvVars: z
    .array(z.string())
    .default([
      "STUDIO_PREVIEW_OVERRIDES",
      "VITE_STUDIO_PREVIEW_OVERRIDES",
      "NEXT_PUBLIC_STUDIO_PREVIEW_OVERRIDES",
      "STUDIO_LIVE_PATCH",
    ]),
  /** Additional static env vars required for a deterministic build. */
  buildEnv: z.record(z.string(), z.string()).default({}),
});
export type FixtureBuildConfig = z.infer<typeof FixtureBuildConfigSchema>;

export const RepositoryFixtureSchema = z.object({
  schemaVersion: z.literal(FIXTURE_SCHEMA_VERSION),
  fixtureId: z.string().min(1),
  repository: z.string().min(1),
  description: z.string().min(1),
  build: FixtureBuildConfigSchema,
  /** Selector awaited before running any interaction or visual capture. */
  readySelector: z.string().min(1),
  /** Optional global variable name that must remain undefined (proves preview overrides are absent). */
  previewOverrideGlobal: z.string().default("__STUDIO_PREVIEW_OVERRIDES__"),
  /** Control map keyed by controlId referenced in versioned decisions. */
  controls: z.record(z.string(), FixtureControlSchema),
});

export type RepositoryFixture = z.infer<typeof RepositoryFixtureSchema>;
