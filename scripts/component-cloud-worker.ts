/**
 * Standalone out-of-process Cloud Implementation Worker CLI.
 *
 * Runs completely independently of any user browser, ChatGPT, Claude, or Antigravity client:
 *   Mode A (Live Convex deployment):
 *     CONVEX_URL=https://... CONVEX_INTERNAL_API_SECRET=... \
 *     npx tsx scripts/component-cloud-worker.ts --project-id <id> --repo-dir <path-or-url>
 *
 *   Mode B (Local isolated job packet — separate OS process execution):
 *     npx tsx scripts/component-cloud-worker.ts --job-file <in.json> --out <out.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { executeApprovedComponentJob } from "../lib/components/live-component-worker";
import type {
  BindingInventory,
  ComponentApprovalManifest,
  RepoFileEntry,
} from "../lib/components/live-component-types";

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

type LocalJobPacket = {
  workerId: string;
  sourceRepo: string;
  approvalManifest: ComponentApprovalManifest;
  inventory: BindingInventory;
  extraFiles?: RepoFileEntry[];
};

async function runLocalJobPacket(jobFile: string, outFile: string) {
  const packet = JSON.parse(readFileSync(jobFile, "utf8")) as LocalJobPacket;
  const startedAt = Date.now();
  const result = executeApprovedComponentJob({
    sourceRepo: packet.sourceRepo,
    approvalManifest: packet.approvalManifest,
    inventory: packet.inventory,
    extraFiles: packet.extraFiles,
    keepCheckout: false,
  });
  const report = {
    workerId: packet.workerId,
    pid: process.pid,
    startedAt,
    finishedAt: Date.now(),
    ...result,
  };
  writeFileSync(outFile, JSON.stringify(report, null, 2), "utf8");
  if (!result.ok && result.state === "failed") {
    process.exitCode = 1;
  }
}

async function runConvexWorker(projectId: string, repoDir: string, workerId: string) {
  const convexUrl = process.env.CONVEX_URL?.trim() || process.env.NEXT_PUBLIC_CONVEX_URL?.trim();
  const serviceSecret = process.env.CONVEX_INTERNAL_API_SECRET?.trim();
  if (!convexUrl || !serviceSecret) {
    throw new Error("CONVEX_URL (or NEXT_PUBLIC_CONVEX_URL) and CONVEX_INTERNAL_API_SECRET are required.");
  }

  const client = new ConvexHttpClient(convexUrl);
  const queued = await client.query(api.componentDecisions.listQueuedJobs, {
    projectId: projectId as Id<"projects">,
    serviceSecret,
  });

  console.log(`[cloud-worker:${workerId}] Found ${queued.length} queued job(s) for project ${projectId}`);
  for (const job of queued) {
    const decision = await client.query(api.componentDecisions.getDecision, {
      projectId: projectId as Id<"projects">,
      decisionId: job.decisionId as Id<"componentDecisions">,
      serviceSecret,
    });
    const manifest = decision.currentApprovalManifest as ComponentApprovalManifest | undefined;
    if (!manifest) continue;

    // Inspect real git HEAD before claiming so drift stops cleanly.
    const execRes = executeApprovedComponentJob({
      sourceRepo: repoDir,
      approvalManifest: manifest,
      inventory: decision.inventory as BindingInventory,
      keepCheckout: false,
    });

    const claim = await client.mutation(api.componentDecisions.claimImplementationJob, {
      jobId: job.jobId as Id<"componentJobs">,
      workerId,
      observedSha: execRes.observedSha || "unknown",
      serviceSecret,
    });
    if (!claim.claimed) {
      console.log(`[cloud-worker:${workerId}] Job ${job.jobId} not claimed (state=${claim.state}, drift=${claim.driftDetected})`);
      continue;
    }

    await client.mutation(api.componentDecisions.checkpointImplementationJob, {
      jobId: job.jobId as Id<"componentJobs">,
      workerId,
      leaseGeneration: claim.leaseGeneration,
      state: "working",
      note: `Applied scoped patch cleanly in isolated clone at ${execRes.observedSha.slice(0, 8)}`,
      serviceSecret,
    });

    if (execRes.ok) {
      await client.mutation(api.componentDecisions.completeImplementationJob, {
        jobId: job.jobId as Id<"componentJobs">,
        workerId,
        leaseGeneration: claim.leaseGeneration,
        observedSha: execRes.observedSha,
        state: "ready_for_review",
        patchDiff: execRes.patchDiff,
        patchDigest: execRes.patchDigest,
        targetFiles: execRes.targetFiles,
        checkSummary: "Patch applied cleanly via git apply in isolated clone; awaiting independent verifier evidence.",
        serviceSecret,
      });
      console.log(`[cloud-worker:${workerId}] Job ${job.jobId} ready_for_review (digest=${execRes.patchDigest.slice(0, 12)})`);
    } else {
      await client.mutation(api.componentDecisions.completeImplementationJob, {
        jobId: job.jobId as Id<"componentJobs">,
        workerId,
        leaseGeneration: claim.leaseGeneration,
        observedSha: execRes.observedSha || manifest.baseSha,
        state: execRes.state,
        checkSummary: execRes.error,
        serviceSecret,
      });
      console.log(`[cloud-worker:${workerId}] Job ${job.jobId} ended with ${execRes.state}: ${execRes.error}`);
    }
  }
}

async function main() {
  const jobFile = parseArg("--job-file");
  const outFile = parseArg("--out");
  if (jobFile && outFile) {
    await runLocalJobPacket(jobFile, outFile);
    return;
  }

  const projectId = parseArg("--project-id");
  const repoDir = parseArg("--repo-dir");
  const workerId = parseArg("--worker-id") || `cloud-worker-${process.pid}`;
  if (projectId && repoDir) {
    await runConvexWorker(projectId, repoDir, workerId);
    return;
  }

  console.error(
    "Usage:\n  npx tsx scripts/component-cloud-worker.ts --job-file <in.json> --out <out.json>\n  npx tsx scripts/component-cloud-worker.ts --project-id <id> --repo-dir <path-or-url>",
  );
  process.exit(2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
