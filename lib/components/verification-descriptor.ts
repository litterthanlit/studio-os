// lib/components/verification-descriptor.ts
// Single versioned pre-approval verification descriptor builder shared between Studio OS
// and the independent live-component verifier.
// Repo-agnostic: discovers tracked repository fixtures & harnesses from configured fixture
// roots, computes canonical fixtureDigest & harnessDigest using the verifier's exact
// serialization, and captures owner-approved visual baselines BEFORE owner approval and
// BEFORE worker execution.

import fs from "node:fs";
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
import type {
  BehaviorAssertion,
  ComponentVerificationContract,
  KnownAffectedConsumerSpec,
  ProtectedConsumerSpec,
  VisualExpectationSpec,
} from "./verification-contract";
import type { EditScopeKind } from "./live-component-types";

export type VerificationHarnessBundle = {
  files: CandidateFileOverlay[];
};

export type DiscoveredFixtureBundle = {
  fixtureDir: string;
  fixturePath: string;
  harnessPath: string;
  fixture: RepositoryFixture;
  harness: VerificationHarnessBundle;
  fixtureDigest: string;
  harnessDigest: string;
  recipe?: {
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

/**
 * Discovers a tracked repository fixture + harness bundle matching `(repoKey, packageRoot, targetFile)`
 * and computes its exact canonical `fixtureDigest` and `harnessDigest`.
 */
export function discoverVerificationFixtureBundle(input: {
  repoKey: string;
  packageRoot?: string;
  modulePath?: string;
  targetFiles?: readonly string[];
  exportName?: string;
  scope?: EditScopeKind;
  fixturesRoots?: readonly string[];
}): DiscoveredFixtureBundle | null {
  const roots = input.fixturesRoots ? [...input.fixturesRoots] : defaultFixturesRoots();
  const normPkg = input.packageRoot ? normalizeSlash(input.packageRoot) : "";
  const normTargets = (input.targetFiles ?? []).map(normalizeSlash);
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
        if (fixture.repository !== input.repoKey) continue;
        if (normPkg && normalizeSlash(fixture.build.workingDir) !== normPkg) continue;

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

        const harness: VerificationHarnessBundle = { files: harnessFiles };
        const fixtureDigest = sha256Hex(stableSerialize(fixture));
        const harnessDigest = computeHarnessFilesDigest(harnessFiles);
        if (!harnessDigest) continue;
        const recipe = loadRecipeFromFixtureDir(dir, scope);

        let score = 10;
        const haystack = [
          fixture.description,
          ...harnessFiles.map((f) => `${f.relativePath}\n${f.content}`),
        ].join("\n");

        for (const t of normTargets) {
          const base = path.posix.basename(t);
          const stem = base.replace(/\.[^.]+$/, "");
          if (haystack.includes(t)) score += 60;
          else if (haystack.includes(base) || haystack.includes(stem)) score += 35;
        }
        if (normModule && haystack.includes(path.posix.basename(normModule, path.posix.extname(normModule)))) {
          score += 15;
        }
        if (input.exportName && haystack.includes(input.exportName)) {
          score += 10;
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

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.bundle ?? null;
}

/**
 * Independently captures owner-approved visual baselines BEFORE owner approval and BEFORE
 * any worker execution by rendering the owner's intended change in an isolated temp build
 * of the pinned fixture + harness in Chromium.
 *
 * Never uses worker candidate output as the approved baseline.
 */
export async function buildPreApprovalVerificationDescriptor(input: {
  repoKey: string;
  baseSha: string;
  packageRoot: string;
  modulePath: string;
  exportName: string;
  targetFiles: string[];
  scope: EditScopeKind;
  baseRepoPath: string;
  nodeModulesDir?: string;
  /** Preview diff representing the owner's intended design change (from Studio's editor, NOT worker output). */
  intendedPreviewDiff: string;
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
  const bundle = discoverVerificationFixtureBundle({
    repoKey: input.repoKey,
    packageRoot: input.packageRoot,
    modulePath: input.modulePath,
    targetFiles: input.targetFiles,
    exportName: input.exportName,
    scope: input.scope,
    fixturesRoots: input.fixturesRoots,
  });

  if (!bundle) {
    return {
      ok: false,
      blockers: [
        {
          code: "MISSING_FIXTURE_BUNDLE",
          message: `No tracked verification fixture + harness found for ${input.repoKey} (${input.packageRoot}).`,
        },
      ],
    };
  }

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

  const recipe = bundle.recipe;
  const tempDecision: LiveComponentDecision = {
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
    scope: {
      kind: input.scope,
      summary: recipe.scopeSpec.summary,
      targetControlId: recipe.scopeSpec.targetControlId,
      inScopeControlIds: recipe.scopeSpec.inScopeControlIds,
      protectedControlIds: recipe.scopeSpec.protectedControlIds,
      ...(recipe.scopeSpec.knownAffectedConsumers
        ? { knownAffectedConsumers: recipe.scopeSpec.knownAffectedConsumers }
        : {}),
      ...(recipe.scopeSpec.requireFullConsumerCoverage !== undefined
        ? { requireFullConsumerCoverage: recipe.scopeSpec.requireFullConsumerCoverage }
        : {}),
    },
    rationale: recipe.rationale ?? `Owner pre-approval baseline for ${input.exportName}`,
    visualExpectations: recipe.visualExpectations.map((v) => ({
      ...v,
      expectedRgbSha256: undefined,
      baselinePngPath: undefined,
    })),
    behaviorAssertions: recipe.behaviorAssertions,
    protectedConsumers: recipe.protectedConsumers,
  };

  const baselineRun = await verifyLiveComponentCandidate({
    decision: tempDecision,
    fixture: bundle.fixture,
    candidate: {
      label: "owner-pre-approval-intended",
      baseRepoPath: input.baseRepoPath,
      expectedBaseRevision: input.baseSha,
      unifiedDiff: input.intendedPreviewDiff,
      harnessFiles: bundle.harness.files,
      approvedTargetFiles: input.targetFiles,
      sharedNodeModulesPath: input.nodeModulesDir,
    },
    environment: "local",
  });

  fs.mkdirSync(input.baselinesDir, { recursive: true });
  const frozenVisuals: VisualExpectationSpec[] = [];
  for (const ve of recipe.visualExpectations) {
    const captured = baselineRun.capturedVisuals[ve.id];
    if (!captured) {
      return {
        ok: false,
        blockers: [
          {
            code: "BASELINE_CAPTURE_MISSING",
            message: `Failed to capture pre-approval owner baseline for frame "${ve.id}".`,
          },
        ],
      };
    }
    const pngPath = path.resolve(input.baselinesDir, `${ve.id}.png`);
    fs.writeFileSync(pngPath, captured.pngBuffer);
    frozenVisuals.push({
      ...ve,
      expectedRgbSha256: captured.rgbSha256,
      baselinePngPath: pngPath,
      maxDiffShare: ve.maxDiffShare ?? 0,
    });
  }

  const approvedBaselinesDigest = computeApprovedBaselinesDigest({
    ...tempDecision,
    visualExpectations: frozenVisuals,
  });

  return {
    ok: true,
    bundle,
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
