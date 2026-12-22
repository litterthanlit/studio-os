// lib/components/verification-descriptor.ts
// Single versioned pre-approval verification descriptor builder shared between Studio OS
// and the independent live-component verifier.
// Repo-agnostic: discovers tracked repository fixtures & harnesses from configured fixture
// roots, computes canonical fixtureDigest & harnessDigest using the verifier's exact
// serialization, and captures owner-approved visual baselines BEFORE owner approval and
// BEFORE worker execution.

import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  computeApprovedBaselinesDigest,
  sha256Hex,
  stableSerialize,
  type LiveComponentDecision,
} from "@/tests/live-component-verifier/contract/decision";
import {
  RepositoryFixtureSchema,
  type RepositoryFixture,
} from "@/tests/live-component-verifier/contract/fixture";
import {
  computeHarnessFilesDigest,
  type CandidateFileOverlay,
} from "@/tests/live-component-verifier/src/builder";
import { verifyLiveComponentCandidate } from "@/tests/live-component-verifier/src/verifier";
import { captureRgbDigest } from "@/tests/live-component-verifier/src/browser-verifier";
import type {
  BehaviorAssertion,
  ComponentVerificationContract,
  KnownAffectedConsumerSpec,
  ProtectedConsumerSpec,
  VisualExpectationSpec,
} from "./verification-contract";
import type { EditScopeKind } from "./live-component-types";
import { generateReactSetup, pinnedExampleImports } from "./verification-react";
import {
  bindVerificationIntent,
  readVerificationIntent,
  requireReferenceEvidence,
  VerificationIntentError,
  type VerificationIntentInput,
} from "./verification-intent";

export type VerificationHarnessBundle = {
  files: CandidateFileOverlay[];
};

/** Reproduce the selected data-* context before React mounts. The resulting bytes are pinned. */
export function contextualizeHarness(
  harness: VerificationHarnessBundle,
  context: Record<string, string> = {},
): VerificationHarnessBundle {
  const keys = Object.keys(context).sort();
  if (!keys.length) return harness;
  for (const key of keys) {
    if (!/^[a-z][a-z0-9-]*$/.test(key) || !/^[a-zA-Z0-9_-]+$/.test(context[key]!)) {
      throw new VerificationIntentError("UNSUPPORTED_CONTEXT", "Unsupported context attribute or value.");
    }
  }
  let mounted = false;
  const files = harness.files.map((file) => {
    if (!/\.html$/i.test(file.relativePath)) return file;
    const content = file.content.replace(/<html\b[^>]*>/i, (tag) => {
      mounted = true;
      for (const key of keys) {
        const attribute = new RegExp(`\\sdata-${key}\\s*=\\s*["']([^"']*)["']`, "i");
        const previous = attribute.exec(tag)?.[1];
        const provider = new RegExp(`<[A-Z][\\w.]*Provider\\b[^>]*\\s${key}\\s*=`);
        if (previous !== context[key] && harness.files.some((f) => provider.test(f.content))) {
          throw new VerificationIntentError("UNSUPPORTED_CONTEXT", `Fixture has a fixed provider for ${key}.`);
        }
        const next = ` data-${key}="${context[key]}"`;
        tag = previous === undefined ? tag.slice(0, -1) + next + ">" : tag.replace(attribute, next);
      }
      return tag;
    });
    return { ...file, content };
  });
  if (!mounted) {
    throw new VerificationIntentError("UNSUPPORTED_CONTEXT", "No context-aware HTML entry in this harness.");
  }
  return { files };
}

export type DiscoveredFixtureBundle = {
  /** Generated examples are returned in memory. Only preconfigured recipes have file paths. */
  fixtureDir?: string;
  fixturePath?: string;
  harnessPath?: string;
  fixture: RepositoryFixture;
  harness: VerificationHarnessBundle;
  fixtureDigest: string;
  harnessDigest: string;
  recipe?: {
    baseRevision?: string;
    route: string;
    stateDescription: string;
    viewport: { width: number; height: number; dpr: number };
    pauseUnrelatedAnimations: string[];
    scopeSpec: {
      summary: string;
      targetControlId: string;
      inScopeControlIds: string[];
      protectedControlIds: string[];
      knownAffectedConsumers?: KnownAffectedConsumerSpec[];
      requireFullConsumerCoverage?: boolean;
    };
    visualExpectations: VisualExpectationSpec[];
    behaviorAssertions: BehaviorAssertion[];
    protectedConsumers: ProtectedConsumerSpec[];
    sourceInstanceId?: string;
    sourceComponentName?: string;
    sourceFilePath?: string;
    rationale?: string;
  };
};

export type VerificationDescriptorInput = {
  fixtureId: string;
  fixtureDigest: string;
  harnessDigest: string;
  route: string;
  stateDescription: string;
  viewport: { width: number; height: number; dpr: number };
  pauseUnrelatedAnimations: string[];
  sourceInstanceId?: string;
  rationale?: string;
  scopeSpec: ComponentVerificationContract["scopeSpec"];
  visualExpectations: VisualExpectationSpec[];
  behaviorAssertions: BehaviorAssertion[];
  protectedConsumers: ProtectedConsumerSpec[];
  approvedBaselinesDigest: string;
};

function normalizeSlash(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function defaultFixturesRoots(): string[] {
  const roots: string[] = [];
  if (process.env.STUDIO_OS_VERIFIER_FIXTURES_DIR?.trim()) {
    for (const entry of process.env.STUDIO_OS_VERIFIER_FIXTURES_DIR.split(path.delimiter)) {
      if (entry.trim()) roots.push(path.resolve(entry.trim()));
    }
  }
  const bundled = path.resolve(process.cwd(), "tests/live-component-verifier/fixtures");
  if (!roots.includes(bundled)) roots.push(bundled);
  return roots;
}

function loadRecipeFromFixtureDir(
  fixtureDir: string,
  scope: EditScopeKind,
): DiscoveredFixtureBundle["recipe"] | undefined {
  const entries = fs.readdirSync(fixtureDir, { withFileTypes: true });

  // 1. Check top-level shared contract recipe (e.g. sample-shared-contract-*.json)
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".json")) continue;
    if (e.name === "fixture.json" || e.name === "harness.json" || e.name === "repo-template.json") {
      continue;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(fixtureDir, e.name), "utf8")) as Record<
        string,
        unknown
      >;
      const vc = (raw.verificationContract ?? raw) as Record<string, unknown>;
      if (
        vc &&
        vc.contractVersion === "live-component-verification-contract/v1" &&
        vc.exampleState &&
        vc.scopeSpec &&
        Array.isArray(vc.visualExpectations) &&
        Array.isArray(vc.behaviorAssertions)
      ) {
        const ex = vc.exampleState as Record<string, unknown>;
        const sc = vc.scopeSpec as Record<string, unknown>;
        const src = (vc.sourceIdentity ?? {}) as Record<string, unknown>;
        return {
          baseRevision: typeof raw.baseRevision === "string" ? raw.baseRevision : undefined,
          route: String(ex.route),
          stateDescription: String(ex.stateDescription),
          viewport: ex.viewport as { width: number; height: number; dpr: number },
          pauseUnrelatedAnimations: Array.isArray(ex.pauseUnrelatedAnimations)
            ? (ex.pauseUnrelatedAnimations as string[])
            : [],
          scopeSpec: sc as NonNullable<DiscoveredFixtureBundle["recipe"]>["scopeSpec"],
          visualExpectations: vc.visualExpectations as VisualExpectationSpec[],
          behaviorAssertions: vc.behaviorAssertions as BehaviorAssertion[],
          protectedConsumers: (vc.protectedConsumers ?? []) as ProtectedConsumerSpec[],
          sourceInstanceId: typeof src.instanceId === "string" ? src.instanceId : undefined,
          sourceComponentName:
            typeof src.exportName === "string"
              ? src.exportName
              : typeof src.componentName === "string"
                ? src.componentName
                : undefined,
          sourceFilePath: typeof src.filePath === "string" ? normalizeSlash(src.filePath) : undefined,
          rationale: typeof vc.rationale === "string" ? vc.rationale : undefined,
        };
      }
    } catch {
      // ignore non-matching JSON files
    }
  }

  // 2. Check decisions/*.decision.json matching scope kind
  const decisionsDir = path.join(fixtureDir, "decisions");
  if (fs.existsSync(decisionsDir) && fs.statSync(decisionsDir).isDirectory()) {
    const decisionFiles = fs
      .readdirSync(decisionsDir)
      .filter((f) => f.endsWith(".decision.json"))
      .sort();
    for (const file of decisionFiles) {
      try {
        const raw = JSON.parse(
          fs.readFileSync(path.join(decisionsDir, file), "utf8"),
        ) as Record<string, unknown>;
        const sc = raw.scope as Record<string, unknown> | undefined;
        if (!sc || (sc.kind && sc.kind !== scope)) continue;
        const ex = raw.exampleState as Record<string, unknown> | undefined;
        const src = (raw.sourceIdentity ?? {}) as Record<string, unknown>;
        if (
          ex &&
          Array.isArray(raw.visualExpectations) &&
          Array.isArray(raw.behaviorAssertions)
        ) {
          return {
            baseRevision: (raw.repository as { baseRevision?: string } | undefined)?.baseRevision,
            route: String(ex.route),
            stateDescription: String(ex.stateDescription),
            viewport: ex.viewport as { width: number; height: number; dpr: number },
            pauseUnrelatedAnimations: Array.isArray(ex.pauseUnrelatedAnimations)
              ? (ex.pauseUnrelatedAnimations as string[])
              : [],
            scopeSpec: {
              summary: String(sc.summary ?? ""),
              targetControlId: String(sc.targetControlId),
              inScopeControlIds: (sc.inScopeControlIds ?? []) as string[],
              protectedControlIds: (sc.protectedControlIds ?? []) as string[],
              ...(Array.isArray(sc.knownAffectedConsumers)
                ? { knownAffectedConsumers: sc.knownAffectedConsumers as KnownAffectedConsumerSpec[] }
                : {}),
              ...(typeof sc.requireFullConsumerCoverage === "boolean"
                ? { requireFullConsumerCoverage: sc.requireFullConsumerCoverage }
                : {}),
            },
            visualExpectations: raw.visualExpectations as VisualExpectationSpec[],
            behaviorAssertions: raw.behaviorAssertions as BehaviorAssertion[],
            protectedConsumers: (raw.protectedConsumers ?? []) as ProtectedConsumerSpec[],
            sourceInstanceId: typeof src.instanceId === "string" ? src.instanceId : undefined,
            sourceComponentName:
              typeof src.exportName === "string"
                ? src.exportName
                : typeof src.componentName === "string"
                  ? src.componentName
                  : undefined,
            sourceFilePath: typeof src.filePath === "string" ? normalizeSlash(src.filePath) : undefined,
            rationale: typeof raw.rationale === "string" ? raw.rationale : undefined,
          };
        }
      } catch {
        // ignore invalid decision files
      }
    }
  }

  return undefined;
}

export type FixtureDiscoveryResolution =
  | { status: "matched"; bundle: DiscoveredFixtureBundle }
  | { status: "unsupported"; reason: string; code?: string }
  | { status: "ambiguous"; candidates: string[]; reason: string };

/**
 * Discovers a tracked repository fixture + harness bundle matching the exact
 * `(repoKey, packageRoot, exportName, modulePath, targetFiles)` and returns an explicit
 * `matched`, `unsupported`, or `ambiguous` resolution (never silently falling back to an
 * unrelated component's fixture).
 */
export type FixtureDiscoveryInput = {
  repoKey: string;
  baseSha?: string;
  baseRepoPath?: string;
  context?: Record<string, string>;
  bindingId?: string;
  packageRoot?: string;
  modulePath?: string;
  targetFiles?: readonly string[];
  exportName?: string;
  scope?: EditScopeKind;
  fixturesRoots?: readonly string[];
};

function matchesPinnedFork(
  input: FixtureDiscoveryInput,
  recipe: DiscoveredFixtureBundle["recipe"],
): boolean {
  if (!input.baseRepoPath || !input.baseSha || !/^[0-9a-f]{40}$/.test(input.baseSha) ||
      recipe?.baseRevision !== input.baseSha || input.targetFiles?.length !== 1 ||
      !input.modulePath || !input.exportName || input.exportName !== recipe.sourceComponentName) {
    return false;
  }
  const target = normalizeSlash(input.targetFiles[0]!);
  const modulePath = normalizeSlash(input.modulePath);
  const matchesExample = recipe.sourceFilePath === target ||
    (recipe.sourceFilePath === modulePath && recipe.scopeSpec.knownAffectedConsumers?.some(
      (c) => c.role === "in-scope" && c.filePath === target,
    ));
  if (!matchesExample) return false;
  // An alias must share the exact immutable Git commit, not just filenames or an export.
  execFileSync("git", ["cat-file", "-e", `${input.baseSha}^{commit}:${modulePath}`], {
    cwd: input.baseRepoPath, stdio: "ignore",
  });
  const source = execFileSync("git", ["cat-file", "blob", `${input.baseSha}:${target}`], {
    cwd: input.baseRepoPath, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  return pinnedExampleImports(source, target, input);
}

export function resolveVerificationFixtureBundle(input: FixtureDiscoveryInput): FixtureDiscoveryResolution {
  const roots = input.fixturesRoots ? [...input.fixturesRoots] : defaultFixturesRoots();
  const normPkg = input.packageRoot ? normalizeSlash(input.packageRoot) : "";
  const normTargets = (input.targetFiles ?? []).map(normalizeSlash).filter(Boolean);
  const normModule = input.modulePath ? normalizeSlash(input.modulePath) : "";
  const scope = input.scope ?? "this-use";

  const scored: Array<{ score: number; bundle: DiscoveredFixtureBundle }> = [];

  for (const root of roots) {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const fixturePath = path.join(dir, "fixture.json");
      const harnessPath = path.join(dir, "harness.json");
      if (!fs.existsSync(fixturePath) || !fs.existsSync(harnessPath)) continue;

      try {
        const rawFixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
        const parsed = RepositoryFixtureSchema.safeParse(rawFixture);
        if (!parsed.success) continue;
        const fixture = parsed.data;
        if (normPkg && normalizeSlash(fixture.build.workingDir) !== normPkg) continue;
        const recipe = loadRecipeFromFixtureDir(dir, scope);
        if (fixture.repository !== input.repoKey && !matchesPinnedFork(input, recipe)) continue;

        const harnessRaw = JSON.parse(fs.readFileSync(harnessPath, "utf8")) as {
          files?: CandidateFileOverlay[] | Record<string, string>;
        };
        if (!harnessRaw || !harnessRaw.files) continue;
        const harnessFiles: CandidateFileOverlay[] = Array.isArray(harnessRaw.files)
          ? harnessRaw.files
          : Object.entries(harnessRaw.files).map(([relativePath, content]) => ({
              relativePath,
              content,
            }));

        const harness = { files: harnessFiles };
        const fixtureDigest = sha256Hex(stableSerialize(fixture));
        const harnessDigest = computeHarnessFilesDigest(harness.files);
        if (!harnessDigest) continue;

        // Enforce exact component identity when the recipe declares one.
        if (
          input.exportName &&
          recipe?.sourceComponentName &&
          recipe.sourceComponentName !== input.exportName
        ) {
          continue;
        }
        // Enforce exact source file match when both modulePath/targetFiles and recipe.sourceFilePath are known.
        if (recipe?.sourceFilePath) {
          const matchesModule = !normModule || recipe.sourceFilePath === normModule;
          const matchesTarget = normTargets.includes(recipe.sourceFilePath);
          if (!matchesModule && !matchesTarget) {
            continue;
          }
        }

        const haystack = [
          fixture.description,
          ...harnessFiles.map((f) => `${f.relativePath}\n${f.content}`),
        ].join("\n");

        // Require an actual source/target/component match — never accept an unrelated fixture
        // merely because it shares `(repoKey, packageRoot)`.
        let matchedTarget = false;
        let score = 0;
        for (const t of normTargets) {
          const base = path.posix.basename(t);
          const stem = base.replace(/\.[^.]+$/, "");
          const relFromPkg = normPkg && t.startsWith(`${normPkg}/`) ? t.slice(normPkg.length + 1) : t;
          if (haystack.includes(t) || haystack.includes(relFromPkg) || haystack.includes(base)) {
            score += 60;
            matchedTarget = true;
          } else if (stem.length >= 4 && haystack.includes(stem)) {
            score += 35;
            matchedTarget = true;
          }
        }
        if (normTargets.length > 0 && !matchedTarget) {
          continue;
        }

        let matchedModuleOrExport = false;
        if (normModule) {
          const modBase = path.posix.basename(normModule);
          const modStem = modBase.replace(/\.[^.]+$/, "");
          const relMod = normPkg && normModule.startsWith(`${normPkg}/`) ? normModule.slice(normPkg.length + 1) : normModule;
          if (
            recipe?.sourceFilePath === normModule ||
            haystack.includes(normModule) ||
            haystack.includes(relMod) ||
            haystack.includes(modBase) ||
            (modStem.length >= 4 && haystack.includes(modStem))
          ) {
            score += 20;
            matchedModuleOrExport = true;
          }
        }
        if (input.exportName) {
          const wordRe = new RegExp(`\\b${input.exportName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
          if (recipe?.sourceComponentName === input.exportName || wordRe.test(haystack)) {
            score += 15;
            matchedModuleOrExport = true;
          }
        }
        if ((normModule || input.exportName) && !matchedModuleOrExport) {
          continue;
        }
        if (recipe) score += 20;

        scored.push({
          score,
          bundle: {
            fixtureDir: dir,
            fixturePath,
            harnessPath,
            fixture,
            harness,
            fixtureDigest,
            harnessDigest,
            recipe,
          },
        });
      } catch {
        // skip unreadable fixture dirs
      }
    }
  }

  if (scored.length === 0) {
    try {
      const generated = generateReactSetup(input);
      if (generated) {
        const harness = contextualizeHarness(generated.harness, input.context);
        const harnessDigest = computeHarnessFilesDigest(harness.files);
        if (harnessDigest) {
          return {
            status: "matched",
            bundle: {
              ...generated, harness, harnessDigest,
              fixtureDigest: sha256Hex(stableSerialize(generated.fixture)),
            },
          };
        }
      }
    } catch {
      // Missing Git objects, unsafe paths and unsupported examples are not verifiable.
    }
    return {
      status: "unsupported",
      reason: `No verified browser fixture matches ${input.exportName ?? input.modulePath ?? "component"} (${normTargets.join(", ") || normModule || "no target"}) in ${input.repoKey}.`,
    };
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0]!.score === scored[1]!.score) {
    return {
      status: "ambiguous",
      candidates: scored
        .filter((s) => s.score === scored[0]!.score)
        .map((s) => s.bundle.fixture.fixtureId),
      reason: `Multiple verification fixtures tied for ${input.exportName ?? input.modulePath ?? "component"} in ${input.repoKey}.`,
    };
  }

  // Resolve the fixture first. A context mismatch on the chosen fixture must
  // never cause a fallback to a different harness with fewer safety checks.
  const bundle = scored[0]!.bundle;
  try {
    const harness = contextualizeHarness(bundle.harness, input.context);
    const harnessDigest = computeHarnessFilesDigest(harness.files)!;
    return { status: "matched", bundle: { ...bundle, harness, harnessDigest } };
  } catch (error) {
    if (!(error instanceof VerificationIntentError)) throw error;
    return { status: "unsupported", reason: error.message, code: error.code };
  }
}

/**
 * Discovers a tracked repository fixture + harness bundle matching `(repoKey, packageRoot, targetFile)`
 * and computes its exact canonical `fixtureDigest` and `harnessDigest`.
 * Returns `null` when no fixture unambiguously matches the exact source component/usage.
 */
export function discoverVerificationFixtureBundle(input: FixtureDiscoveryInput): DiscoveredFixtureBundle | null {
  const res = resolveVerificationFixtureBundle(input);
  return res.status === "matched" ? res.bundle : null;
}

/**
 * Independently captures owner-approved visual baselines BEFORE owner approval and BEFORE
 * any worker execution by rendering the owner's intended change in an isolated temp build
 * of the pinned fixture + harness in Chromium.
 *
 * Never uses worker candidate output as the approved baseline.
 */
export async function buildPreApprovalVerificationDescriptor(input: VerificationIntentInput & {
  nodeModulesDir?: string;
  /** Output directory where owner-approved baseline PNGs are frozen before approval. */
  baselinesDir: string;
  fixturesRoots?: readonly string[];
}): Promise<
  | {
      ok: true;
      bundle: DiscoveredFixtureBundle;
      descriptor: VerificationDescriptorInput;
    }
  | {
      ok: false;
      blockers: Array<{ code: string; message: string }>;
    }
> {
  if (!input.inventory || !input.values) {
    return { ok: false, blockers: [
      { code: "MISSING_VERIFICATION_INTENT", message: "Missing approved binding inventory or edit." },
    ] };
  }
  const resolution = resolveVerificationFixtureBundle({
    ...input, context: input.inventory.context, bindingId: Object.keys(input.values)[0],
  });

  if (resolution.status === "ambiguous") {
    return {
      ok: false,
      blockers: [
        {
          code: "AMBIGUOUS_FIXTURE_BUNDLE",
          message: resolution.reason,
        },
      ],
    };
  }
  if (resolution.status !== "matched") {
    return {
      ok: false,
      blockers: [
        {
          code: resolution.code ?? "UNSUPPORTED_FIXTURE_BUNDLE",
          message: resolution.reason,
        },
      ],
    };
  }
  const bundle = resolution.bundle;

  if (!bundle.recipe) {
    return {
      ok: false,
      blockers: [
        {
          code: "MISSING_FIXTURE_RECIPE",
          message: `Fixture ${bundle.fixture.fixtureId} has no contract recipe for scope "${input.scope}".`,
        },
      ],
    };
  }

  try {
    return await captureReference(input, bundle, bundle.recipe);
  } catch (error) {
    const blocker = error instanceof VerificationIntentError
      ? { code: error.code, message: error.message }
      : { code: "REFERENCE_CAPTURE_FAILED", message: "Failed to build or measure the pinned example." };
    return { ok: false, blockers: [blocker] };
  }
}

async function captureReference(
  input: VerificationIntentInput & { nodeModulesDir?: string; baselinesDir: string },
  bundle: DiscoveredFixtureBundle,
  setup: NonNullable<DiscoveredFixtureBundle["recipe"]>,
) {
  const intent = readVerificationIntent(input, setup);
  const decisionFor = (recipe: typeof setup): LiveComponentDecision => ({
    schemaVersion: "live-component-decision/v1",
    approval: {
      approvalId: "pre-approval-baseline-capture",
      projectId: "pre-approval",
      directionId: "pre-approval",
      approvedBy: "owner",
      approvedAt: Date.now(),
    },
    repository: {
      name: input.repoKey,
      baseRevision: input.baseSha,
    },
    sourceIdentity: {
      componentName: input.exportName,
      filePath: input.modulePath,
      exportName: input.exportName,
      instanceId: recipe.sourceInstanceId ?? recipe.scopeSpec.targetControlId,
      approvedTargetFiles: input.targetFiles,
    },
    exampleState: {
      fixtureId: bundle.fixture.fixtureId,
      fixtureDigest: bundle.fixtureDigest,
      harnessDigest: bundle.harnessDigest,
      route: recipe.route,
      stateDescription: recipe.stateDescription,
      viewport: recipe.viewport,
      pauseUnrelatedAnimations: recipe.pauseUnrelatedAnimations,
    },
    scope: { kind: input.scope, ...recipe.scopeSpec },
    rationale: recipe.rationale ?? `Owner pre-approval baseline for ${input.exportName}`,
    visualExpectations: recipe.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: undefined,
      baselinePngPath: undefined,
    })),
    behaviorAssertions: recipe.behaviorAssertions,
    protectedConsumers: recipe.protectedConsumers,
  });

  const candidate = {
    baseRepoPath: input.baseRepoPath,
    expectedBaseRevision: input.baseSha,
    harnessFiles: bundle.harness.files,
    approvedTargetFiles: input.targetFiles,
    sharedNodeModulesPath: input.nodeModulesDir,
  };
  // Reuse only the probes and safety checks. The unedited build supplies
  // observations, so the provisional target/sibling verdicts are discarded.
  const sourceDecision = decisionFor(setup);
  sourceDecision.behaviorAssertions = setup.behaviorAssertions.map((a) =>
    a.category === "target-effect" || a.category === "protected-invariant"
      ? { ...a, label: `Measure original ${a.controlId}`, measurement: intent.requested }
      : a,
  );
  const clean = await verifyLiveComponentCandidate({
    decision: sourceDecision,
    fixture: bundle.fixture,
    candidate: { ...candidate, label: "unchanged-source" },
    collectControlText: true,
    environment: "local",
  });
  const recipe = bindVerificationIntent(setup, intent, clean);
  const tempDecision = decisionFor(recipe);
  const baselineRun = await verifyLiveComponentCandidate({
    decision: tempDecision,
    fixture: bundle.fixture,
    candidate: { ...candidate, label: "owner-pre-approval-intended", unifiedDiff: input.intendedPreviewDiff },
    collectControlText: true,
    environment: "local",
  });
  requireReferenceEvidence(tempDecision, intent, baselineRun, input.intendedPreviewDiff);

  fs.mkdirSync(input.baselinesDir, { recursive: true });
  const frozenVisuals: VisualExpectationSpec[] = [];
  for (const ve of recipe.visualExpectations) {
    const captured = baselineRun.capturedVisuals[ve.id];
    if (!captured) {
      return {
        ok: false as const,
        blockers: [
          {
            code: "BASELINE_CAPTURE_MISSING",
            message: `Failed to capture pre-approval owner baseline for frame "${ve.id}".`,
          },
        ],
      };
    }
    const contentAddressedPngPath = path.resolve(input.baselinesDir, `${captured.rgbSha256}.png`);
    if (!fs.existsSync(contentAddressedPngPath)) {
      fs.writeFileSync(contentAddressedPngPath, captured.pngBuffer, { flag: "wx" });
    } else if (!fs.lstatSync(contentAddressedPngPath).isFile() ||
      (await captureRgbDigest(fs.readFileSync(contentAddressedPngPath))).rgbSha256 !== captured.rgbSha256) {
      throw new VerificationIntentError("INVALID_VISUAL_BASELINE", "Stored PNG differs from the captured pixels.");
    }
    frozenVisuals.push({
      ...ve,
      expectedRgbSha256: captured.rgbSha256,
      maxDiffShare: 0,
    });
  }

  const approvedBaselinesDigest = computeApprovedBaselinesDigest({
    ...tempDecision,
    visualExpectations: frozenVisuals,
  });

  return {
    ok: true as const,
    bundle: { ...bundle, recipe },
    descriptor: {
      fixtureId: bundle.fixture.fixtureId,
      fixtureDigest: bundle.fixtureDigest,
      harnessDigest: bundle.harnessDigest,
      route: recipe.route,
      stateDescription: recipe.stateDescription,
      viewport: recipe.viewport,
      pauseUnrelatedAnimations: recipe.pauseUnrelatedAnimations,
      sourceInstanceId: recipe.sourceInstanceId,
      rationale: recipe.rationale,
      scopeSpec: recipe.scopeSpec,
      visualExpectations: frozenVisuals,
      behaviorAssertions: recipe.behaviorAssertions,
      protectedConsumers: recipe.protectedConsumers,
      approvedBaselinesDigest,
    },
  };
}
