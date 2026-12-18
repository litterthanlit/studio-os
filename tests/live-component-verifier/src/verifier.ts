import {
  computeApprovedBaselinesDigest,
  type LiveComponentDecision,
  renderAcceptanceCriteria,
  sha256Hex,
  stableSerialize,
  validateDecision,
} from "../contract/decision";
import { RepositoryFixtureSchema, type RepositoryFixture } from "../contract/fixture";
import {
  type BehaviorCheckResult,
  type DimensionStatus,
  type EvidenceEnvironment,
  type ExecutionTrust,
  type JobContext,
  REPORT_SCHEMA_VERSION,
  rollupStatus,
  type ScopeControlOutcome,
  type ScopeCoverage,
  type UntestedConsumer,
  type VerificationReport,
} from "../contract/report";
import { buildCandidateCleanly, type CandidateSourceSpec } from "./builder";
import { runHeadlessBrowserVerification } from "./browser-verifier";

export type VerifyCandidateInput = {
  collectControlText?: boolean;
  decision: LiveComponentDecision;
  fixture: RepositoryFixture;
  candidate: CandidateSourceSpec;
  environment?: EvidenceEnvironment;
  screenshotOutDir?: string;
  runtimeVisualBaselines?: Record<string, { rgbSha256?: string; pngBuffer?: Buffer }>;
  /** Optional staleness guard: reject if decision approvalHash does not match this expected hash. */
  expectedApprovalHash?: string;
  /** Optional fixture guard: reject if fixture digest changed from the approved fixture. */
  expectedFixtureDigest?: string;
  /** Optional harness guard: reject if harness files changed from the approved harness. */
  expectedHarnessDigest?: string | null;
  /** Optional job/lease context to bind into the report. */
  jobContext?: JobContext;
  /**
   * Disallowed in v1.3: signing credentials must NEVER exist in the process that runs untrusted
   * repository builds or browser verification. Hosted signing must happen in a separate trusted
   * process after the disposable, uncredentialed sandbox finishes.
   */
  hostedWorkerSigner?: never;
};

export type VerifyCandidateOutput = {
  controlText?: Record<string, string>;
  report: VerificationReport;
  capturedVisuals: Record<string, { rgbSha256: string; pngBuffer: Buffer }>;
};

function evaluateScopeDimension(
  decision: LiveComponentDecision,
  fixture: RepositoryFixture,
  behaviorChecks: BehaviorCheckResult[],
  unapprovedChangedFiles: string[],
): VerificationReport["scope"] {
  const intendedChanges: ScopeControlOutcome[] = [];
  const unintendedChanges: ScopeControlOutcome[] = [];
  const unverifiedControls: ScopeControlOutcome[] = [];

  const checkStatuses: DimensionStatus[] = [];
  const sampledControlIds = new Set<string>();

  if (unapprovedChangedFiles.length > 0) {
    checkStatuses.push("failed");
  }

  // 1. Evaluate every in-scope control (must exhibit its intended effect).
  for (const controlId of decision.scope.inScopeControlIds) {
    const label = decision.scope.knownAffectedConsumers?.find((c) =>
      c.role === "in-scope" && c.controlId === controlId)?.label ?? fixture.controls[controlId]?.label ?? controlId;
    const relevant = behaviorChecks.filter(
      (check) => check.controlId === controlId && check.category === "target-effect",
    );
    if (relevant.length === 0) {
      const outcome: ScopeControlOutcome = {
        controlId,
        label,
        role: "in-scope",
        status: "unverified",
        expected: "target-effect assertion",
        observed: "no assertion evaluated",
        detail: `In-scope control "${label}" had no target-effect evidence.`,
      };
      unverifiedControls.push(outcome);
      checkStatuses.push("unverified");
      continue;
    }
    const status = rollupStatus(relevant.map((r) => r.status));
    if (status !== "unverified") sampledControlIds.add(controlId);
    const firstNonPass = relevant.find((r) => r.status !== "passed") ?? relevant[0]!;
    const outcome: ScopeControlOutcome = {
      controlId,
      label,
      role: "in-scope",
      status,
      expected: firstNonPass.expected,
      observed: firstNonPass.observed,
      detail: firstNonPass.reason,
    };
    if (status === "unverified") {
      unverifiedControls.push(outcome);
    } else {
      intendedChanges.push(outcome);
    }
    checkStatuses.push(status);
  }

  // 2. Evaluate every protected control (must NOT experience unintended changes).
  for (const controlId of decision.scope.protectedControlIds) {
    const consumer = decision.protectedConsumers.find((c) => c.controlId === controlId);
    const label = consumer?.label ?? fixture.controls[controlId]?.label ?? controlId;
    const relevant = behaviorChecks.filter(
      (check) =>
        check.controlId === controlId &&
        (check.category === "protected-invariant" ||
          check.category === "disabled" ||
          check.category === "loading"),
    );
    if (relevant.length === 0) {
      const outcome: ScopeControlOutcome = {
        controlId,
        label,
        role: "protected",
        status: "unverified",
        expected: consumer?.expectedSummary ?? "protected invariant assertion",
        observed: "no assertion evaluated",
        detail: `Protected control "${label}" was not exercised; missing evidence cannot pass.`,
      };
      unverifiedControls.push(outcome);
      checkStatuses.push("unverified");
      continue;
    }
    const status = rollupStatus(relevant.map((r) => r.status));
    if (status !== "unverified") sampledControlIds.add(controlId);
    const failing = relevant.find((r) => r.status === "failed");
    const unverified = relevant.find((r) => r.status === "unverified");
    if (failing) {
      unintendedChanges.push({
        controlId,
        label,
        role: "protected",
        status: "failed",
        expected: failing.expected,
        observed: failing.observed,
        detail: consumer ? `${failing.reason} (${consumer.reason})` : failing.reason,
      });
    } else if (unverified) {
      unverifiedControls.push({
        controlId,
        label,
        role: "protected",
        status: "unverified",
        expected: unverified.expected,
        observed: unverified.observed,
        detail: consumer ? `${unverified.reason} (${consumer.reason})` : unverified.reason,
      });
    }
    checkStatuses.push(status);
  }

  // 3. Distinguish sampled consumers from the complete discovered set of affected uses.
  const known = decision.scope.knownAffectedConsumers ?? [];
  const untestedAffectedConsumers: UntestedConsumer[] = [];
  let sampledKnown = 0;

  for (const item of known) {
    if (item.controlId && sampledControlIds.has(item.controlId)) {
      sampledKnown += 1;
    } else {
      untestedAffectedConsumers.push({
        id: item.id,
        label: item.label,
        filePath: item.filePath,
        role: item.role,
        reason: item.controlId
          ? `Mapped control "${item.controlId}" could not be sampled (${item.reason}).`
          : `Not mounted in this browser fixture (${item.reason}).`,
      });
    }
  }

  const totalKnown =
    known.length > 0
      ? known.length
      : decision.scope.inScopeControlIds.length + decision.scope.protectedControlIds.length;
  const effectiveSampledKnown = known.length > 0 ? sampledKnown : sampledControlIds.size;
  const coverageComplete = untestedAffectedConsumers.length === 0 && unverifiedControls.length === 0;

  if (decision.scope.requireFullConsumerCoverage && untestedAffectedConsumers.length > 0) {
    checkStatuses.push("unverified");
  }

  const coverage: ScopeCoverage = {
    sampledControlIds: [...sampledControlIds].sort(),
    totalKnownAffectedConsumers: totalKnown,
    sampledKnownAffectedConsumers: effectiveSampledKnown,
    untestedAffectedConsumers,
    coverageComplete,
    note: coverageComplete
      ? `Sampled ${effectiveSampledKnown}/${totalKnown} known affected consumer(s); no untested affected uses declared.`
      : `Sampled ${effectiveSampledKnown}/${totalKnown} known affected consumer(s); ${untestedAffectedConsumers.length} other affected use(s) not tested in this fixture${
          untestedAffectedConsumers.length > 0
            ? ` (${untestedAffectedConsumers.map((u) => u.label).join(", ")})`
            : ""
        }.`,
  };

  const status = rollupStatus(checkStatuses);
  let summary: string;
  if (status === "passed") {
    summary = `All ${decision.scope.inScopeControlIds.length} in-scope control(s) matched and all ${decision.scope.protectedControlIds.length} sampled protected control(s) remained intact.${
      untestedAffectedConsumers.length > 0
        ? ` Note: ${untestedAffectedConsumers.length} additional known use(s) remain untested (${untestedAffectedConsumers.map((u) => u.label).join(", ")}).`
        : ""
    }`;
  } else if (status === "failed") {
    const parts: string[] = [];
    if (unapprovedChangedFiles.length > 0) {
      parts.push(`Unapproved changed files outside target allowlist: ${unapprovedChangedFiles.join(", ")}`);
    }
    const failedIntended = intendedChanges.filter((c) => c.status === "failed");
    if (failedIntended.length > 0) {
      parts.push(
        `Missing intended change on: ${failedIntended.map((c) => `${c.label} (expected ${c.expected}, got ${c.observed})`).join("; ")}`,
      );
    }
    if (unintendedChanges.length > 0) {
      parts.push(
        `Unintended changes on: ${unintendedChanges.map((c) => `${c.label} (expected ${c.expected}, got ${c.observed})`).join("; ")}`,
      );
    }
    summary = parts.join(" | ");
  } else {
    const missingNames = [
      ...unverifiedControls.map((c) => c.label),
      ...(decision.scope.requireFullConsumerCoverage
        ? untestedAffectedConsumers.map((u) => u.label)
        : []),
    ];
    summary = `Scope unverified — could not test required consumer(s): ${missingNames.join(", ")}.`;
  }

  return {
    status,
    summary,
    intendedChanges,
    unintendedChanges,
    unverifiedControls,
    coverage,
  };
}

/**
 * End-to-end independent live component verifier:
 * 1. Validates the versioned decision contract & preserves owner approvalHash verbatim.
 * 2. Validates the repository fixture schema & checks pinned fixtureDigest / harnessDigest / baselinesDigest.
 * 3. Independently builds from the approved Git tree (`git archive`, zero dirty files) with preview overrides stripped.
 * 4. Independently derives changed files and compares them to approved targetFiles.
 * 5. Runs headless Chromium and binds exact UTF-8 patchDigest + complete verified inputs into the report.
 */
export async function verifyLiveComponentCandidate(
  input: VerifyCandidateInput,
): Promise<VerifyCandidateOutput> {
  const startedAt = Date.now();
  const environment: EvidenceEnvironment = input.environment ?? "local";

  const validatedDecision = validateDecision(input.decision);
  if (!validatedDecision.ok) {
    throw new Error(`Invalid decision contract [${validatedDecision.code}]: ${validatedDecision.message}`);
  }
  const decision = validatedDecision.decision;
  const approvalHash = validatedDecision.approvalHash;
  const verificationSpecDigest = validatedDecision.verificationSpecDigest;
  const approvedBaselinesDigest = computeApprovedBaselinesDigest(decision);

  const staleReasons: string[] = [];
  if (input.expectedApprovalHash && input.expectedApprovalHash !== approvalHash) {
    staleReasons.push(
      `Decision approvalHash (${approvalHash}) does not match expected current approval (${input.expectedApprovalHash}).`,
    );
  }

  const fixture = RepositoryFixtureSchema.parse(input.fixture);
  if (fixture.fixtureId !== decision.exampleState.fixtureId) {
    throw new Error(
      `Fixture mismatch: decision expects "${decision.exampleState.fixtureId}", got "${fixture.fixtureId}".`,
    );
  }
  const fixtureDigest = sha256Hex(stableSerialize(fixture));
  const pinnedFixtureDigest = input.expectedFixtureDigest ?? decision.exampleState.fixtureDigest;
  if (pinnedFixtureDigest && pinnedFixtureDigest !== fixtureDigest) {
    staleReasons.push(
      `Fixture digest changed (${fixtureDigest}) from approved fixture digest (${pinnedFixtureDigest}).`,
    );
  }

  const approvedTargetFiles =
    input.candidate.approvedTargetFiles ?? decision.sourceIdentity.approvedTargetFiles ?? [];

  const acceptanceCriteriaMarkdown = renderAcceptanceCriteria({
    ...decision,
    approval: { ...decision.approval, approvalHash },
  });
  const acceptanceCriteriaDigest = sha256Hex(acceptanceCriteriaMarkdown);

  const cleanBuild = buildCandidateCleanly(fixture, {
    ...input.candidate,
    expectedBaseRevision: input.candidate.expectedBaseRevision ?? decision.repository.baseRevision,
    approvedTargetFiles: approvedTargetFiles.length > 0 ? approvedTargetFiles : undefined,
  });

  const pinnedHarnessDigest =
    input.expectedHarnessDigest !== undefined
      ? input.expectedHarnessDigest
      : decision.exampleState.harnessDigest;
  if (pinnedHarnessDigest !== undefined && pinnedHarnessDigest !== cleanBuild.harnessDigest) {
    staleReasons.push(
      `Harness digest changed (${cleanBuild.harnessDigest ?? "null"}) from approved harness digest (${pinnedHarnessDigest ?? "null"}).`,
    );
  }
  if (cleanBuild.unapprovedChangedFiles.length > 0) {
    staleReasons.push(
      `Candidate modified files outside approved targets: ${cleanBuild.unapprovedChangedFiles.join(", ")}.`,
    );
  }

  const verifiedInputsDigest = sha256Hex(
    stableSerialize({
      baseRevision: cleanBuild.baseRevision,
      fixtureId: fixture.fixtureId,
      fixtureDigest,
      harnessDigest: cleanBuild.harnessDigest,
      approvedBaselinesDigest,
      patchDigest: cleanBuild.patchDigest,
      overlayBundleDigest: cleanBuild.overlayBundleDigest,
      approvedTargetFiles: [...approvedTargetFiles].sort(),
    }),
  );

  try {
    const browserRun = await runHeadlessBrowserVerification({
      collectControlText: input.collectControlText,
      distDir: cleanBuild.distDir,
      entryFile: cleanBuild.entryFile,
      fixture,
      decision,
      screenshotOutDir: input.screenshotOutDir,
      runtimeVisualBaselines: input.runtimeVisualBaselines,
    });

    const behaviorChecks = [...browserRun.behaviorChecks];
    const hasExplicitRuntimeCheck = decision.behaviorAssertions.some(
      (a) => a.measurement.kind === "no-runtime-errors",
    );
    if (!hasExplicitRuntimeCheck) {
      const totalErrors =
        browserRun.runtimeErrors.pageErrors.length +
        browserRun.runtimeErrors.consoleErrors.length +
        browserRun.runtimeErrors.failedRequests.length;
      behaviorChecks.push({
        id: "implicit-runtime-errors",
        label: "Zero unexpected browser runtime errors",
        category: "runtime",
        trigger: "idle",
        status: totalErrors === 0 ? "passed" : "failed",
        expected: "0 runtime errors",
        observed: `${totalErrors} error(s)`,
        reason:
          totalErrors === 0
            ? "No page errors, console errors, or failed local requests occurred."
            : `Detected ${totalErrors} browser runtime error(s).`,
      });
    }

    if (!cleanBuild.previewOverridesStripped || browserRun.previewOverridesDetectedAtRuntime) {
      behaviorChecks.push({
        id: "clean-build-preview-override-guard",
        label: "Preview overrides stripped in clean build",
        category: "runtime",
        trigger: "idle",
        status: "failed",
        expected: "preview overrides absent",
        observed: "preview overrides detected",
        reason: "Clean build must execute with all editor preview overrides removed.",
      });
    }

    const visualStatus = rollupStatus(browserRun.visualChecks.map((c) => c.status));
    const visualPassed = browserRun.visualChecks.filter((c) => c.status === "passed").length;
    const visualFailed = browserRun.visualChecks.filter((c) => c.status === "failed").length;
    const visualUnverified = browserRun.visualChecks.filter((c) => c.status === "unverified").length;
    const visualSummary =
      visualStatus === "passed"
        ? `All ${visualPassed} visual capture(s) matched approved baselines.`
        : visualStatus === "failed"
          ? `${visualFailed} visual capture(s) differed from baseline (${visualPassed} passed, ${visualUnverified} unverified).`
          : `${visualUnverified} visual capture(s) unverified (no approved baseline digest/PNG).`;

    const coreBehaviorChecks = behaviorChecks.filter(
      (c) => c.category !== "protected-invariant" && c.category !== "target-effect",
    );
    const behaviorDimensionChecks = coreBehaviorChecks.length > 0 ? coreBehaviorChecks : behaviorChecks;
    const behaviorStatus = rollupStatus(behaviorDimensionChecks.map((c) => c.status));
    const behaviorPassed = behaviorDimensionChecks.filter((c) => c.status === "passed").length;
    const behaviorFailed = behaviorDimensionChecks.filter((c) => c.status === "failed").length;
    const behaviorUnverified = behaviorDimensionChecks.filter((c) => c.status === "unverified").length;
    const behaviorSummary =
      behaviorStatus === "passed"
        ? `All ${behaviorPassed} behavioral & runtime check(s) passed.`
        : behaviorStatus === "failed"
          ? `${behaviorFailed} behavioral/runtime check(s) failed (${behaviorPassed} passed, ${behaviorUnverified} unverified).`
          : `${behaviorUnverified} behavioral check(s) unverified.`;

    const scopeDimension = evaluateScopeDimension(
      decision,
      fixture,
      behaviorChecks,
      cleanBuild.unapprovedChangedFiles,
    );

    let overall = rollupStatus([visualStatus, behaviorStatus, scopeDimension.status]);
    if (staleReasons.length > 0 && overall === "passed") {
      overall = "failed";
    }

    const executionTrust: ExecutionTrust =
      environment === "simulated" ? "simulated" : "untrusted-local";

    const report: VerificationReport = {
      schemaVersion: REPORT_SCHEMA_VERSION,
      scopeKind: decision.scope.kind,
      scopeSummary: decision.scope.summary,
      overall,
      visual: {
        status: visualStatus,
        summary: visualSummary,
        checks: browserRun.visualChecks,
      },
      behavior: {
        status: behaviorStatus,
        summary: behaviorSummary,
        checks: behaviorChecks,
      },
      scope: scopeDimension,
      runtimeErrors: browserRun.runtimeErrors,
      binding: {
        approvalId: decision.approval.approvalId,
        approvalHash,
        verificationSpecDigest,
        repository: decision.repository.name,
        baseRevision: cleanBuild.baseRevision,
        candidateLabel: cleanBuild.candidateLabel,
        candidateRevision: cleanBuild.candidateRevision,
        patchDigest: cleanBuild.patchDigest,
        overlayBundleDigest: cleanBuild.overlayBundleDigest,
        harnessDigest: cleanBuild.harnessDigest,
        approvedBaselinesDigest,
        verifiedInputsDigest,
        approvedTargetFiles: [...approvedTargetFiles].sort(),
        observedChangedFiles: cleanBuild.observedChangedFiles,
        unapprovedChangedFiles: cleanBuild.unapprovedChangedFiles,
        bundleDigest: cleanBuild.bundleDigest,
        fixtureId: fixture.fixtureId,
        fixtureDigest,
        acceptanceCriteriaDigest,
        ...(input.jobContext ? { jobContext: input.jobContext } : {}),
      },
      provenance: {
        environment,
        executionTrust,
        runner: "studio-os-live-component-verifier/v1.3",
        browserVersion: browserRun.browserVersion,
        builtFromGitTree: cleanBuild.builtFromGitTree,
        independentCleanBuild: true,
        previewOverridesStripped: cleanBuild.previewOverridesStripped,
        previewOverridesDetectedAtRuntime: browserRun.previewOverridesDetectedAtRuntime,
        executedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
      },
      acceptanceCriteriaMarkdown,
      staleReasons,
    };

    if ((input as Record<string, unknown>).hostedWorkerSigner !== undefined) {
      throw new Error(
        "HOSTED_ISOLATION_BLOCKED: signing credentials must never be passed into the build/browser verification process. Sign in a separate trusted process outside the disposable sandbox.",
      );
    }

    return {
      report,
      ...(browserRun.controlText ? { controlText: browserRun.controlText } : {}),
      capturedVisuals: browserRun.capturedVisuals,
    };
  } finally {
    cleanBuild.cleanup();
  }
}
