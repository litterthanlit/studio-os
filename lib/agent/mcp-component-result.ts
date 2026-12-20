import type { agentGetComponentDecision } from "./convex-agent-client";

type Decision = Awaited<ReturnType<typeof agentGetComponentDecision>>;

export type ComponentResult = {
  ok: boolean;
  projectId: string;
  decisionId: string;
  resumeUrl: string;
  decision: Decision;
  preparation?: unknown;
  suggested?: unknown;
  hostCompatibility?: unknown;
};

// The browser editor fetches its own source under the scoped Studio session.
// Avoid sending workspace files, patches, lease data and verification reports
// through the model or duplicating consumer graphs for every control.
export function componentResult(
  result: ComponentResult,
  projectId: string,
  requestedId?: string,
) {
  const { decision, decisionId, resumeUrl } = result;
  if (
    !result.ok ||
    !decisionId ||
    !decision ||
    result.projectId !== projectId ||
    decision.projectId !== projectId ||
    decision.decisionId !== decisionId ||
    (requestedId && requestedId !== decisionId)
  ) {
    throw new Error(
      "The returned component does not match the requested decision.",
    );
  }
  const { inventory } = decision;
  return {
    ok: true,
    projectId,
    decisionId,
    resumeUrl,
    canvasUrl: resumeUrl,
    preparation: result.preparation,
    hostCompatibility: result.hostCompatibility,
    suggested: result.suggested,
    decision: {
      projectId,
      decisionId,
      repoKey: decision.repoKey,
      baseSha: decision.baseSha,
      packageRoot: decision.packageRoot,
      modulePath: decision.modulePath,
      exportName: decision.exportName,
      componentId: decision.componentId,
      exampleId: decision.exampleId,
      adapterStatus: decision.adapterStatus,
      stack: decision.stack,
      lastOpenedHost: decision.lastOpenedHost,
      revision: decision.revision,
      inventoryHash: decision.inventoryHash,
      inventory: {
        inventoryHash: inventory.inventoryHash,
        context: inventory.context,
        contextDimensions: inventory.contextDimensions?.map(
          ({ key, label, options }) => ({ key, label, options }),
        ),
        bindings: inventory.bindings.map(({ scopes, ...binding }) => ({
          ...binding,
          scopes: scopes.map(({ scope, targetFile, affectedConsumers }) => ({
            scope,
            targetFile,
            consumerCount: affectedConsumers.length,
          })),
        })),
        sourceTargets: inventory.sourceTargets,
        unsupportedLimits: inventory.unsupportedLimits,
      },
      workingValues: decision.workingValues,
      workingScope: decision.workingScope,
      workingCallSiteMatcher: decision.workingCallSiteMatcher,
      activeAlternativeId: decision.activeAlternativeId,
      alternatives: decision.alternatives.map(
        ({ id, label, inventoryHash, scope, values }) => ({
          id,
          label,
          inventoryHash,
          scope,
          values,
        }),
      ),
      annotations: decision.annotations,
      currentApprovalId: decision.currentApprovalId,
      currentApprovalHash: decision.currentApprovalHash,
      jobs: decision.jobs.map(
        ({
          jobId,
          state,
          executor,
          verificationStatus,
          driftDetected,
          prUrl,
        }) => ({
          jobId,
          state,
          executor,
          verificationStatus,
          driftDetected,
          prUrl,
        }),
      ),
    },
  };
}
