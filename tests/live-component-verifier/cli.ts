#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  renderAcceptanceCriteria,
  sha256Hex,
  stableSerialize,
  validateDecision,
} from "./contract/decision";
import { RepositoryFixtureSchema } from "./contract/fixture";
import {
  type EvidenceEnvironment,
  formatGitHubCheckRun,
  prepareTrustedHostedCheckRun,
  validateEvidenceBinding,
} from "./contract/report";
import { ingestPr186ApprovalAndPatch, Pr186JobRecordSchema } from "./integration/pr186-bridge";
import { type CandidateFileOverlay, computeHarnessFilesDigest } from "./src/builder";
import { captureRgbDigest } from "./src/browser-verifier";
import { verifyLiveComponentCandidate } from "./src/verifier";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const [command = "help", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    if (eq >= 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
    } else {
      const next = rest[i + 1];
      if (next && !next.startsWith("--")) {
        flags[token.slice(2)] = next;
        i++;
      } else {
        flags[token.slice(2)] = true;
      }
    }
  }
  return { command, flags };
}

function requireStringFlag(flags: Record<string, string | boolean>, name: string): string {
  const val = flags[name];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Missing required flag --${name}`);
  }
  return val;
}

/**
 * Parses an optional nullable CLI flag so absent (`undefined`) and explicit `"null"` (`null`) are distinct.
 */
function parseNullableFlag(flags: Record<string, string | boolean>, name: string): string | null | undefined {
  const val = flags[name];
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  if (trimmed === "null") return null;
  return trimmed;
}

function readJsonFile(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
}

function findFirstExisting(dir: string, candidates: string[]): string | null {
  for (const name of candidates) {
    const full = path.join(dir, name);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === "help" || flags.help) {
    process.stdout.write(
      [
        "Studio OS · Independent Live Component Verifier CLI (v1.3)",
        "",
        "Commands:",
        "  verify                 Build candidate from clean Git tree and verify visual, behavior, and scope verdicts",
        "    --decision <path>                  Versioned decision JSON (live-component-decision/v1)",
        "    --fixture <path>                   Repository fixture JSON (live-component-fixture/v1)",
        "    --repo <path>                      Base repository directory",
        "    [--commit <sha>]                   Git commit ref in --repo to build as candidate",
        "    [--patch <path>]                   Unified diff file applied verbatim on top of base Git tree",
        "    [--expected-patch-digest <sha>]    Required 64-hex SHA-256 of exact UTF-8 patch bytes",
        "    [--label <name>]                   Human-readable candidate label",
        "    [--node-modules <path>]            Preinstalled node_modules for local runs (disallowed in hosted mode)",
        "    [--env local|hosted|simulated]     Claimed provenance label (never grants hosted trust alone)",
        "    [--format json|github-check|markdown] Output format (default: json)",
        "    [--out <path>]                     Optional file path to write JSON report",
        "    [--screenshots <dir>]              Optional directory to save captured PNGs",
        "    [--expected-approval-hash <sha>]   Optional expected current approvalHash staleness guard",
        "    [--expected-fixture-digest <sha>]  Optional pinned fixture SHA-256 guard",
        "    [--expected-harness-digest <sha>]  Optional pinned harness SHA-256 guard",
        "",
        "  accept-handoff         Positive integration runner consuming unmodified PR #186 approval + worker exports",
        "    --handoff-dir <dir>                Directory containing unmodified approval, worker-result, diff, sha256, job",
        "    --repo <path>                      Pinned clean checkout of the target repository",
        "    --fixture <path>                   Repository fixture JSON (live-component-fixture/v1)",
        "    [--harness <path>]                 Optional harness JSON ({ files: [...] })",
        "    [--node-modules <path>]            Optional local node_modules path for build",
        "    [--expected-lease <n>]             Optional authoritative current lease generation",
        "    [--out <path>]                     Optional JSON output path",
        "    Exit codes: 0=passed, 1=failed, 2=unverified, 3=blocked (missing/incompatible handoff artifacts)",
        "",
        "  criteria               Generate human-readable acceptance criteria Markdown from a decision",
        "    --decision <path>",
        "",
        "  validate-evidence      Check report binding, observations, job/lease freshness, and hosted attestation",
        "    --report <path> --approval-id <id> --approval-hash <sha>",
        "    [--decision <path>] [--verification-spec-digest <sha>] [--fixture-digest <sha>]",
        "    [--harness-digest <sha|null>] [--baselines-digest <sha>] [--verified-inputs-digest <sha>]",
        "    [--candidate-revision <rev>] [--patch-digest <sha|null>] [--overlay-digest <sha|null>]",
        "    [--job-id <id>] [--worker-id <id>] [--lease-generation <n>] [--revoked-job-ids <csv>]",
        "    [--require-trusted-hosted] [--allow-simulated]",
        "",
        "  prepare-hosted-check   Prepare (do NOT publish) a trusted hosted GitHub Check payload behind full validation",
        "    (alias: publish-hosted-check; NEVER fills expectations from --report; pass 'null' explicitly when unused)",
        "    --report <path> --decision <path> --approval-id <id> --approval-hash <sha>",
        "    --verification-spec-digest <sha> --fixture-digest <sha> --harness-digest <sha|null>",
        "    --baselines-digest <sha> --verified-inputs-digest <sha> --candidate-revision <rev>",
        "    --patch-digest <sha|null> --overlay-digest <sha|null>",
        "    --job-id <id> --worker-id <id> --lease-generation <n> [--revoked-job-ids <csv>]",
        "    (requires STUDIO_TRUSTED_WORKER_SECRET env var)",
        "",
      ].join("\n"),
    );
    return;
  }

  if (command === "criteria") {
    const raw = readJsonFile(requireStringFlag(flags, "decision"));
    const validated = validateDecision(raw);
    if (!validated.ok) {
      process.stderr.write(`Decision invalid [${validated.code}]: ${validated.message}\n`);
      process.exit(2);
    }
    process.stdout.write(renderAcceptanceCriteria(validated.decision));
    return;
  }

  if (command === "accept-handoff") {
    const handoffDir = path.resolve(requireStringFlag(flags, "handoff-dir"));
    const baseRepoPath = path.resolve(requireStringFlag(flags, "repo"));
    const fixture = RepositoryFixtureSchema.parse(readJsonFile(requireStringFlag(flags, "fixture")));
    const harnessFile = typeof flags.harness === "string"
      ? flags.harness : findFirstExisting(handoffDir, ["harness.json"]);
    const harnessFiles = harnessFile
      ? (readJsonFile(harnessFile) as { files: CandidateFileOverlay[] }).files
      : undefined;
    const expectedLease =
      typeof flags["expected-lease"] === "string"
        ? Number.parseInt(flags["expected-lease"], 10)
        : undefined;

    const approvalFile = findFirstExisting(handoffDir, ["approval.json", "approval-single.json"]);
    const diffFile = findFirstExisting(handoffDir, ["worker.diff", "worker-single.diff"]);
    const shaFile = findFirstExisting(handoffDir, ["patch.sha256", "worker-single.sha256"]);
    const workerFile = findFirstExisting(handoffDir, ["worker-result.json", "worker-result-single.json"]);
    const jobFile = findFirstExisting(handoffDir, ["job.json", "job-single.json"]);
    const revokedFile = findFirstExisting(handoffDir, ["revoked-jobs.json"]);

    const blockerIssues: Array<{ code: string; field: string; message: string }> = [];
    if (!approvalFile) {
      blockerIssues.push({
        code: "MISSING_APPROVAL_FILE",
        field: "handoffDir",
        message: `No approval.json or approval-single.json found in ${handoffDir}.`,
      });
    }
    if (!diffFile) {
      blockerIssues.push({
        code: "MISSING_WORKER_DIFF",
        field: "handoffDir",
        message: `No worker.diff or worker-single.diff found in ${handoffDir}.`,
      });
    }
    if (!jobFile) {
      blockerIssues.push({
        code: "MISSING_JOB_RECORD",
        field: "handoffDir",
        message: `No job.json or job-single.json found in ${handoffDir}.`,
      });
    }

    const emission = approvalFile ? readJsonFile(approvalFile) : undefined;
    const rawUnifiedDiff = diffFile ? fs.readFileSync(diffFile, "utf8") : "";
    const reportedPatchDigest = shaFile ? fs.readFileSync(shaFile, "utf8").trim() : undefined;
    const workerResult = workerFile ? readJsonFile(workerFile) : undefined;
    const jobRecord = jobFile ? readJsonFile(jobFile) : undefined;
    const revokedJobIds: string[] = revokedFile ? (readJsonFile(revokedFile) as string[]) : [];

    const ingestion = emission
      ? ingestPr186ApprovalAndPatch({
          emission,
          rawUnifiedDiff,
          reportedPatchDigest,
          baseRepoPath,
          workerResult,
          jobRecord,
          mode: "worker",
        })
      : null;

    if (ingestion && !ingestion.ok) {
      blockerIssues.push(...ingestion.issues);
    }

    // Enforce lease & revocation checks when jobRecord is present
    let parsedJob: ReturnType<typeof Pr186JobRecordSchema.safeParse> | null = null;
    if (jobRecord !== undefined) {
      parsedJob = Pr186JobRecordSchema.safeParse(jobRecord);
      if (parsedJob.success) {
        if (revokedJobIds.includes(parsedJob.data.jobId)) {
          blockerIssues.push({
            code: "JOB_REVOKED",
            field: "job.jobId",
            message: `Job "${parsedJob.data.jobId}" is revoked.`,
          });
        }
        if (
          expectedLease !== undefined &&
          Number.isFinite(expectedLease) &&
          parsedJob.data.leaseGeneration !== expectedLease
        ) {
          blockerIssues.push({
            code: "STALE_LEASE_GENERATION",
            field: "job.leaseGeneration",
            message: `Job leaseGeneration ${parsedJob.data.leaseGeneration} does not match expected current lease ${expectedLease}.`,
          });
        }
      }
    }

    // Enforce pinned fixture & harness digests and pre-approved visual expectations before execution
    const fixtureDigest = sha256Hex(stableSerialize(fixture));
    const harnessDigest = computeHarnessFilesDigest(harnessFiles);
    const runtimeVisualBaselines: Record<string, { pngBuffer: Buffer }> = Object.create(null);
    if (ingestion?.ok) {
      const dec = ingestion.decision;
      // Resolve only the validated SHA from the frozen decision. Never follow an
      // absolute path from another machine or trust a file just because of its name.
      const baselineDir = path.join(handoffDir, "baselines");
      for (const frame of dec.visualExpectations) {
        const sha = frame.expectedRgbSha256;
        try {
          if (!sha || !/^[a-f0-9]{64}$/.test(sha)) throw new Error("Missing RGB SHA-256");
          const file = path.join(baselineDir, sha + ".png");
          if (fs.lstatSync(baselineDir).isSymbolicLink() || !fs.lstatSync(file).isFile()) {
            throw new Error("Invalid baseline path");
          }
          const pngBuffer = fs.readFileSync(file);
          const pixels = await captureRgbDigest(pngBuffer);
          if (pixels.rgbSha256 !== sha) throw new Error("Decoded RGB digest mismatch");
          runtimeVisualBaselines[frame.id] = { pngBuffer };
        } catch {
          blockerIssues.push({
            code: "INVALID_VISUAL_BASELINE",
            field: "decision.visualExpectations",
            message: `Missing or invalid approved PNG for ${frame.id} (${sha ?? "no digest"}).`,
          });
        }
      }
      if (dec.exampleState.fixtureDigest !== fixtureDigest) {
        blockerIssues.push({
          code: "FIXTURE_DIGEST_MISMATCH",
          field: "decision.exampleState.fixtureDigest",
          message: `Approved fixtureDigest (${dec.exampleState.fixtureDigest}) does not match supplied fixture (${fixtureDigest}).`,
        });
      }
      if ((dec.exampleState.harnessDigest ?? null) !== harnessDigest) {
        blockerIssues.push({
          code: "HARNESS_DIGEST_MISMATCH",
          field: "decision.exampleState.harnessDigest",
          message: `Approved harnessDigest (${dec.exampleState.harnessDigest ?? "null"}) does not match supplied harness (${harnessDigest ?? "null"}).`,
        });
      }
      if (dec.protectedConsumers.length === 0 && dec.scope.protectedControlIds.length === 0) {
        blockerIssues.push({
          code: "MISSING_PROTECTED_CONSUMERS",
          field: "decision.protectedConsumers",
          message: "Approved contract declares no protected consumers or protected controls to guard scope.",
        });
      }
    }

    if (blockerIssues.length > 0 || !ingestion || !ingestion.ok) {
      const blockedPayload = {
        status: "blocked" as const,
        provenance: "local (unmodified handoff intake — zero repair or approval regeneration)",
        handoffDir: path.basename(handoffDir),
        ownerHashVerified: ingestion ? ingestion.ownerHashVerified : false,
        contractDigestVerified: ingestion ? ingestion.contractDigestVerified : null,
        preservedApprovalId: ingestion ? ingestion.preservedApprovalId : null,
        preservedApprovalHash: ingestion ? ingestion.preservedApprovalHash : null,
        incompatibleContractPaths: ingestion && !ingestion.ok ? ingestion.incompatibleContractPaths : [],
        blockers: blockerIssues,
      };
      if (typeof flags.out === "string") {
        const outPath = path.resolve(flags.out);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, `${JSON.stringify(blockedPayload, null, 2)}\n`, "utf8");
      }
      process.stdout.write(`${JSON.stringify(blockedPayload, null, 2)}\n`);
      process.exit(3);
    }

    const jobContext =
      parsedJob && parsedJob.success
        ? {
            jobId: parsedJob.data.jobId,
            leaseGeneration: parsedJob.data.leaseGeneration,
            workerId: parsedJob.data.workerId,
          }
        : undefined;

    const { report } = await verifyLiveComponentCandidate({
      decision: ingestion.decision,
      runtimeVisualBaselines,
      fixture,
      candidate: {
        label: `handoff:${path.basename(handoffDir)}`,
        baseRepoPath,
        expectedBaseRevision: ingestion.decision.repository.baseRevision,
        unifiedDiff: rawUnifiedDiff,
        expectedPatchDigest: ingestion.patchDigest,
        approvedTargetFiles: ingestion.decision.sourceIdentity.approvedTargetFiles,
        harnessFiles,
        sharedNodeModulesPath:
          typeof flags["node-modules"] === "string"
            ? path.resolve(flags["node-modules"])
            : undefined,
      },
      environment: "local",
      expectedApprovalHash: ingestion.preservedApprovalHash,
      expectedFixtureDigest: fixtureDigest,
      expectedHarnessDigest: harnessDigest,
      jobContext,
    });

    const acceptedPayload = {
      status: report.overall,
      provenance: "local (unmodified handoff verified in headless Chromium)",
      report,
    };
    if (typeof flags.out === "string") {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(acceptedPayload, null, 2)}\n`, "utf8");
    }
    process.stdout.write(`${JSON.stringify(acceptedPayload, null, 2)}\n`);
    if (report.overall === "passed") process.exit(0);
    if (report.overall === "failed") process.exit(1);
    process.exit(2);
  }

  if (
    command === "validate-evidence" ||
    command === "prepare-hosted-check" ||
    command === "publish-hosted-check"
  ) {
    const rawReport = readJsonFile(requireStringFlag(flags, "report"));
    const expectedDecision =
      typeof flags.decision === "string"
        ? (() => {
            const v = validateDecision(readJsonFile(flags.decision));
            if (!v.ok) throw new Error(`Invalid --decision: ${v.message}`);
            return v.decision;
          })()
        : undefined;
    const expectedLease =
      typeof flags["lease-generation"] === "string"
        ? Number.parseInt(flags["lease-generation"], 10)
        : undefined;
    const revokedJobIds =
      typeof flags["revoked-job-ids"] === "string"
        ? flags["revoked-job-ids"]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : command === "validate-evidence"
          ? undefined
          : [];

    const baseExpectations = {
      expectedApprovalId: requireStringFlag(flags, "approval-id"),
      expectedApprovalHash: requireStringFlag(flags, "approval-hash"),
      expectedDecision,
      expectedVerificationSpecDigest:
        typeof flags["verification-spec-digest"] === "string"
          ? flags["verification-spec-digest"]
          : undefined,
      expectedFixtureDigest:
        typeof flags["fixture-digest"] === "string" ? flags["fixture-digest"] : undefined,
      expectedHarnessDigest: parseNullableFlag(flags, "harness-digest"),
      expectedBaselinesDigest:
        typeof flags["baselines-digest"] === "string" ? flags["baselines-digest"] : undefined,
      expectedVerifiedInputsDigest:
        typeof flags["verified-inputs-digest"] === "string"
          ? flags["verified-inputs-digest"]
          : undefined,
      expectedCandidateRevision:
        typeof flags["candidate-revision"] === "string" ? flags["candidate-revision"] : undefined,
      expectedPatchDigest: parseNullableFlag(flags, "patch-digest"),
      expectedOverlayBundleDigest: parseNullableFlag(flags, "overlay-digest"),
      expectedJobId: typeof flags["job-id"] === "string" ? flags["job-id"] : undefined,
      expectedWorkerId: typeof flags["worker-id"] === "string" ? flags["worker-id"] : undefined,
      expectedLeaseGeneration: Number.isFinite(expectedLease) ? expectedLease : undefined,
      revokedJobIds,
      trustedWorkerSecret: process.env.STUDIO_TRUSTED_WORKER_SECRET?.trim() || undefined,
    };

    if (command === "prepare-hosted-check" || command === "publish-hosted-check") {
      if (!baseExpectations.trustedWorkerSecret) {
        process.stderr.write("STUDIO_TRUSTED_WORKER_SECRET is required for prepare-hosted-check.\n");
        process.exit(2);
      }
      const gated = prepareTrustedHostedCheckRun(rawReport, {
        ...baseExpectations,
        trustedWorkerSecret: baseExpectations.trustedWorkerSecret,
      });
      process.stdout.write(`${JSON.stringify(gated, null, 2)}\n`);
      process.exit(gated.ok && gated.readyToPublish && gated.payload.conclusion === "success" ? 0 : 1);
    }

    const result = validateEvidenceBinding(rawReport, {
      ...baseExpectations,
      allowSimulated: Boolean(flags["allow-simulated"]),
      requireTrustedHosted: Boolean(flags["require-trusted-hosted"]),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ok ? 0 : 1);
  }

  if (command === "verify") {
    const decisionRaw = readJsonFile(requireStringFlag(flags, "decision"));
    const validated = validateDecision(decisionRaw);
    if (!validated.ok) {
      process.stderr.write(`Decision invalid [${validated.code}]: ${validated.message}\n`);
      process.exit(2);
    }
    const fixture = RepositoryFixtureSchema.parse(readJsonFile(requireStringFlag(flags, "fixture")));
    const baseRepoPath = path.resolve(requireStringFlag(flags, "repo"));
    const candidateCommit = typeof flags.commit === "string" ? flags.commit : undefined;
    const patchPath = typeof flags.patch === "string" ? path.resolve(flags.patch) : undefined;
    const unifiedDiff = patchPath ? fs.readFileSync(patchPath, "utf8") : undefined;
    const label =
      typeof flags.label === "string"
        ? flags.label
        : candidateCommit
          ? `commit:${candidateCommit.slice(0, 10)}`
          : patchPath
            ? path.basename(patchPath)
            : "base";
    const envFlag = typeof flags.env === "string" ? flags.env : "local";
    const environment: EvidenceEnvironment =
      envFlag === "hosted" || envFlag === "simulated" ? envFlag : "local";

    const { report } = await verifyLiveComponentCandidate({
      decision: validated.decision,
      fixture,
      candidate: {
        label,
        baseRepoPath,
        candidateCommit,
        unifiedDiff,
        expectedPatchDigest:
          typeof flags["expected-patch-digest"] === "string"
            ? flags["expected-patch-digest"]
            : undefined,
        sharedNodeModulesPath:
          typeof flags["node-modules"] === "string"
            ? path.resolve(flags["node-modules"])
            : undefined,
      },
      environment,
      screenshotOutDir:
        typeof flags.screenshots === "string" ? path.resolve(flags.screenshots) : undefined,
      expectedApprovalHash:
        typeof flags["expected-approval-hash"] === "string"
          ? flags["expected-approval-hash"]
          : undefined,
      expectedFixtureDigest:
        typeof flags["expected-fixture-digest"] === "string"
          ? flags["expected-fixture-digest"]
          : undefined,
      expectedHarnessDigest: parseNullableFlag(flags, "expected-harness-digest"),
    });

    if (typeof flags.out === "string") {
      const outPath = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }

    const format = typeof flags.format === "string" ? flags.format : "json";
    if (format === "github-check") {
      process.stdout.write(`${JSON.stringify(formatGitHubCheckRun(report), null, 2)}\n`);
    } else if (format === "markdown") {
      process.stdout.write(`${formatGitHubCheckRun(report).summary}\n`);
    } else {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }

    if (report.overall === "passed") process.exit(0);
    if (report.overall === "failed") process.exit(1);
    process.exit(2);
  }

  process.stderr.write(`Unknown command "${command}". Run with --help for usage.\n`);
  process.exit(2);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(2);
});
