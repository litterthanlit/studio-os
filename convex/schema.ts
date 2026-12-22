import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { captureMetadata, capturesTable } from "./captureSchema";

const timestamp = v.number();
const reviewResult = {
  verdict: v.union(v.literal("pass"), v.literal("fail"), v.literal("inconclusive")),
  reason: v.string(),
  reviewedAt: timestamp,
  // The owner's answer to a result that is not an exact match. The verdict above never changes.
  acceptance: v.optional(v.object({
    acceptedBy: v.id("users"),
    acceptedAt: timestamp,
    reason: v.optional(v.string()),
  })),
};

const role = v.union(v.literal("admin"), v.literal("member"));
const roleSource = v.union(v.literal("allowlist"), v.literal("manual"), v.literal("claim"));
const projectVisibility = v.union(v.literal("private"), v.literal("shared"), v.literal("published"));
const projectStatus = v.union(v.literal("active"), v.literal("archived"), v.literal("deleted"));
const provider = v.union(
  v.literal("openrouter"),
  v.literal("openai"),
  v.literal("lummi"),
  v.literal("arena"),
  v.literal("pinterest"),
  v.literal("dribbble"),
  v.literal("savee"),
  v.literal("cosmosso"),
  v.literal("resend"),
  v.literal("github"),
  v.literal("internal")
);
const inspirationSource = v.union(v.literal("lummi"), v.literal("arena"), v.literal("pinterest"), v.literal("upload"), v.literal("sample"));
const curationStatus = v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected"), v.literal("featured"));
const referenceSource = v.union(
  v.literal("arena"),
  v.literal("pinterest"),
  v.literal("cosmosso"),
  v.literal("savee"),
  v.literal("dribbble"),
  v.literal("upload"),
  v.literal("extension"),
  v.literal("lummi")
);

export default defineSchema({
  ...authTables,
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    tokenIdentifier: v.optional(v.string()),
    subject: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    onboardingComplete: v.optional(v.boolean()),
    status: v.optional(v.union(v.literal("active"), v.literal("disabled"))),
    createdAt: v.optional(timestamp),
    updatedAt: v.optional(timestamp),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_token", ["tokenIdentifier"])
    .index("by_subject", ["subject"]),

  roles: defineTable({
    userId: v.id("users"),
    role,
    source: roleSource,
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_user", ["userId"])
    .index("by_user_role", ["userId", "role"])
    .index("by_role", ["role"]),

  projects: defineTable({
    ownerId: v.id("users"),
    agentCreationId: v.optional(v.string()),
    name: v.string(),
    slug: v.string(),
    brief: v.optional(v.string()),
    color: v.string(),
    visibility: projectVisibility,
    status: projectStatus,
    linkedRepo: v.optional(
      v.object({
        source: v.union(v.literal("github"), v.literal("folder-upload")),
        fullName: v.string(),
        githubRepoId: v.optional(v.number()),
        installationId: v.optional(v.number()),
        defaultBranch: v.optional(v.string()),
        rootPath: v.optional(v.string()),
        repoKey: v.optional(v.string()),
        lastSyncedRef: v.optional(v.string()),
        lastAnalyzedAt: v.optional(v.number()),
        analyzerVersion: v.optional(v.string()),
      }),
    ),
    linkedRepoKey: v.optional(v.string()),
    preview: v.optional(
      v.object({
        coverImageUrl: v.optional(v.string()),
        screenCount: v.number(),
        frameCount: v.number(),
        refCount: v.number(),
        codeCount: v.optional(v.number()),
        palette: v.optional(v.array(v.string())),
        rects: v.optional(
          v.array(
            v.object({
              kind: v.union(
                v.literal("artboard"),
                v.literal("frame"),
                v.literal("reference"),
                v.literal("text"),
                v.literal("code"),
              ),
              leftPct: v.number(),
              topPct: v.number(),
              widthPct: v.number(),
              heightPct: v.number(),
              fill: v.optional(v.string()),
              hasChildren: v.optional(v.boolean()),
            }),
          ),
        ),
        updatedAt: timestamp,
      }),
    ),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_owner", ["ownerId"])
    .index("by_owner_slug", ["ownerId", "slug"])
    .index("by_owner_creation", ["ownerId", "agentCreationId"])
    .index("by_owner_repo_key", ["ownerId", "linkedRepoKey"])
    .index("by_slug", ["slug"])
    .index("by_status", ["status"]),

  githubInstallations: defineTable({
    userId: v.id("users"),
    installationId: v.number(),
    accountLogin: v.string(),
    accountType: v.union(v.literal("User"), v.literal("Organization")),
    repositorySelection: v.union(v.literal("all"), v.literal("selected")),
    permissionsSnapshot: v.object({
      contents: v.literal("read"),
      metadata: v.literal("read"),
    }),
    ownAccount: v.optional(v.boolean()),
    suspendedAt: v.optional(timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_user", ["userId"])
    .index("by_installation", ["installationId"]),

  repoSnapshots: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    analyzerVersion: v.string(),
    ref: v.string(),
    framework: v.string(),
    tailwindVersion: v.union(v.literal("v4"), v.literal("v3"), v.literal("none")),
    fonts: v.array(
      v.object({
        family: v.string(),
        source: v.string(),
        weights: v.array(v.string()),
      }),
    ),
    routes: v.array(
      v.object({
        path: v.string(),
        filePath: v.string(),
        kind: v.string(),
      }),
    ),
    components: v.array(
      v.object({
        name: v.string(),
        importPath: v.string(),
        filePath: v.string(),
        props: v.optional(v.array(v.string())),
      }),
    ),
    extractedCssVars: v.any(),
    summary: v.any(),
    createdAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_owner", ["ownerId"]),

  // One canvas document per project (looked up `.unique()` on by_project).
  // `revision` is the shared expectedRevision counter for UI + agent writes.
  // `contentHash` is the persist fingerprint; identical hashes are no-ops.
  // `lastWriter` / `lastAgentAt` / `lastAgentRevision` are document-level
  // authorship for live agent presence (not a CRDT).
  canvasDocuments: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    schemaVersion: v.number(),
    documentVersion: v.number(),
    revision: v.number(),
    state: v.any(),
    status: projectStatus,
    lastSavedAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    contentHash: v.optional(v.string()),
    lastSnapshotAt: v.optional(timestamp),
    lastSnapshotRevision: v.optional(v.number()),
    snapshotRevisions: v.optional(v.array(v.number())),
    lastWriter: v.optional(v.union(v.literal("user"), v.literal("agent"))),
    lastAgentAt: v.optional(timestamp),
    lastAgentRevision: v.optional(v.number()),
  })
    .index("by_project", ["projectId"])
    .index("by_owner", ["ownerId"])
    .index("by_owner_project", ["ownerId", "projectId"])
    .index("by_status", ["status"]),

  // Retention: not every revision. Agent writes, every 20th user revision, or
  // 10 minutes since last snapshot. Newest 20 per document are kept.
  canvasSnapshots: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    canvasDocumentId: v.id("canvasDocuments"),
    revision: v.number(),
    state: v.any(),
    createdAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_document_revision", ["canvasDocumentId", "revision"])
    .index("by_owner", ["ownerId"]),

  // Private visual decisions outlive canvas revisions and trimmed brainstorm messages.
  captures: capturesTable,
  approvals: defineTable({
    version: v.literal(1),
    projectId: v.id("projects"),
    directionId: v.string(),
    expectedRevision: v.number(),
    pickedOptionMessageId: v.string(),
    optionId: v.string(),
    itemId: v.string(),
    targetCaptureId: v.id("captures"),
    metadata: captureMetadata,
    beforeCaptureId: v.optional(v.id("captures")),
    beforeMetadata: v.optional(captureMetadata),
    annotations: v.string(),
    reason: v.optional(v.string()),
    approvedBy: v.id("users"),
    approvedAt: timestamp,
    previousApprovalId: v.optional(v.id("approvals")),
    approvalHash: v.string(),
    // Lifecycle updates leave the signed-off fields above untouched.
    current: v.boolean(),
    targetConnectionId: v.optional(v.union(v.id("agentTokens"), v.id("oauthGrants"))),
    pendingImplementationCaptureId: v.optional(v.id("captures")),
    acknowledgedAt: v.optional(timestamp),
    codeRevision: v.optional(v.string()),
    implementationCaptureId: v.optional(v.id("captures")),
    implementedAt: v.optional(timestamp),
    latestReview: v.optional(v.object(reviewResult)),
    verifiedAt: v.optional(timestamp),
  })
    .index("by_project_current", ["projectId", "current"])
    .index("by_project_direction_current", ["projectId", "directionId", "current"]),
  approvalReviews: defineTable({
    projectId: v.id("projects"),
    approvalId: v.id("approvals"),
    approvalHash: v.string(),
    implementationCaptureId: v.id("captures"),
    codeRevision: v.string(),
    ...reviewResult,
  })
    .index("by_project", ["projectId"])
    .index("by_approval", ["approvalId"]),

  // Project-level design state (taste profile + design tokens). One row per
  // project, looked up `.unique()` on by_project. Written by the signed-in
  // editor; read by every agent route when the caller does not pass them.
  // localStorage (`studio-os:*` project state) stays a cache.
  projectDesignState: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    tasteProfile: v.optional(v.any()),
    designTokens: v.optional(v.any()),
    tasteUpdatedAt: v.optional(timestamp),
    tokensUpdatedAt: v.optional(timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_owner", ["ownerId"]),

  // Generation runs (master plan 1.1; absorbs the 0.10 agentRuns table). Every
  // editor, agent and benchmark generation is one row: queued → running →
  // complete | partial | failed, with step checkpoints, progress events and outputs.
  generationRuns: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    kind: v.union(
      v.literal("screen"),
      v.literal("screen-set"),
      v.literal("section"),
      v.literal("restyle"),
      v.literal("stress-test"),
      v.literal("benchmark")
    ),
    briefId: v.optional(v.id("designBriefs")),
    inputHash: v.string(),
    status: v.union(
      v.literal("queued"),
      v.literal("running"),
      v.literal("complete"),
      v.literal("partial"),
      v.literal("failed")
    ),
    input: v.any(),
    steps: v.array(
      v.object({
        key: v.string(),
        status: v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("failed")),
        startedAt: v.optional(timestamp),
        endedAt: v.optional(timestamp),
        error: v.optional(v.string()),
        checkpoint: v.optional(v.any()),
        checkpointOffloaded: v.optional(v.boolean()),
      })
    ),
    progress: v.array(v.object({ step: v.string(), at: timestamp, detail: v.optional(v.string()) })),
    outputs: v.array(v.object({ kind: v.string(), ref: v.string(), data: v.optional(v.any()) })),
    result: v.optional(v.any()),
    resultOffloaded: v.optional(v.boolean()),
    error: v.optional(v.string()),
    missing: v.optional(v.array(v.string())),
    costMicros: v.optional(v.number()),
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: v.optional(timestamp),
  })
    .index("by_project", ["projectId"])
    .index("by_status", ["status"])
    .index("by_owner", ["ownerId"]),

  // Overflow step checkpoints and large terminal results for `generationRuns`,
  // keeping every run row safely below Convex's 1 MiB document cap.
  generationRunCheckpoints: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    runId: v.id("generationRuns"),
    stepKey: v.string(),
    chunkIndex: v.number(),
    chunkCount: v.number(),
    encoding: v.union(v.literal("raw"), v.literal("json-chunks")),
    payload: v.any(),
    updatedAt: timestamp,
  })
    .index("by_run", ["runId"])
    .index("by_run_step", ["runId", "stepKey"])
    .index("by_project", ["projectId"])
    .index("by_owner", ["ownerId"]),

  // Public canvas images (references, image-node replacements). Private captures live separately.
  assets: defineTable({
    ownerId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    storageId: v.id("_storage"),
    url: v.string(),
    hash: v.string(),
    mime: v.string(),
    byteSize: v.number(),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    source: v.union(v.literal("upload"), v.literal("import"), v.literal("generated"), v.literal("capture")),
    createdAt: timestamp,
  })
    .index("by_hash", ["hash"])
    .index("by_project", ["projectId"])
    .index("by_project_hash", ["projectId", "hash"])
    .index("by_owner", ["ownerId"])
    .index("by_storage_id", ["storageId"]),

  // ── Design Memory (master plan 1.1) ─────────────────────────────────────
  // Measured + perceived reference analysis, cached per content hash + analyzer version.
  referenceAnalyses: defineTable({
    ownerId: v.id("users"),
    assetHash: v.string(),
    assetId: v.optional(v.id("assets")),
    analyzerVersion: v.string(),
    measured: v.any(),
    perceived: v.any(),
    confidence: v.number(),
    createdAt: timestamp,
  }).index("by_owner_asset_version", ["ownerId", "assetHash", "analyzerVersion"]),

  // Versioned design briefs (goal, output type, per-reference roles, conflicts, questions).
  designBriefs: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    version: v.number(),
    brief: v.any(),
    createdAt: timestamp,
  }).index("by_project_version", ["projectId", "version"]),

  // Taste in layers: derived (from references) ← explicit (designer) ← learned (accepted preferences).
  tasteLayers: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    kind: v.union(v.literal("derived"), v.literal("explicit"), v.literal("learned")),
    cacheKey: v.optional(v.string()),
    data: v.any(),
    provenance: v.array(v.any()),
    updatedAt: timestamp,
  }).index("by_project_kind", ["projectId", "kind"]),

  // Scoped preferences learned from design actions (proposed → accepted | rejected).
  preferences: defineTable({
    ownerId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    dimension: v.string(),
    rule: v.string(),
    value: v.any(),
    scope: v.object({
      level: v.union(v.literal("node"), v.literal("screen"), v.literal("project"), v.literal("user")),
      targetId: v.optional(v.string()),
    }),
    evidence: v.object({ eventIds: v.array(v.string()), count: v.number() }),
    confidence: v.number(),
    status: v.union(v.literal("proposed"), v.literal("accepted"), v.literal("rejected")),
    origin: v.union(v.literal("human-edit"), v.literal("agent-edit"), v.literal("variant-pick"), v.literal("inferred")),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_owner", ["ownerId"])
    .index("by_project_status", ["projectId", "status"]),

  // Design token sets (legacy DesignSystemTokens + DTCG form).
  tokenSets: defineTable({
    ownerId: v.id("users"),
    projectId: v.id("projects"),
    name: v.string(),
    tokens: v.any(),
    dtcg: v.optional(v.any()),
    modes: v.optional(v.any()),
    updatedAt: timestamp,
  }).index("by_project", ["projectId"]),

  // Judge calibration (master plan 2.4): design pairs and human A / B / tie labels.
  evalPairs: defineTable({
    pairId: v.string(),
    set: v.string(),
    category: v.string(),
    prompt: v.string(),
    /** Legacy inline screenshots; new imports store images in `evalPairImages` so scans stay small (B-23). */
    aImage: v.optional(v.string()),
    bImage: v.optional(v.string()),
    /** What produced each side (e.g. "raw", "harnessed"); hidden from labelers. */
    aSource: v.string(),
    bSource: v.string(),
    judge: v.optional(
      v.object({ winner: v.union(v.literal("a"), v.literal("b"), v.literal("tie")), confidence: v.number(), model: v.string() }),
    ),
    createdAt: timestamp,
  })
    .index("by_pair", ["pairId"])
    .index("by_set", ["set"]),

  /** Screenshot blobs for `evalPairs`, read only for the single pair currently shown to an admin (B-23). */
  evalPairImages: defineTable({
    pairId: v.string(),
    aImage: v.string(),
    bImage: v.string(),
  }).index("by_pair", ["pairId"]),

  evalLabels: defineTable({
    pairId: v.string(),
    labelerId: v.id("users"),
    choice: v.union(v.literal("a"), v.literal("b"), v.literal("tie")),
    reason: v.string(),
    createdAt: timestamp,
  })
    .index("by_pair", ["pairId"])
    .index("by_labeler_pair", ["labelerId", "pairId"]),

  // Model-call telemetry (tokens, latency, cost estimate), batched from the server.
  modelCalls: defineTable({
    step: v.string(),
    model: v.string(),
    inputTokens: v.number(),
    outputTokens: v.number(),
    cachedInputTokens: v.number(),
    latencyMs: v.number(),
    finishReason: v.union(v.null(), v.string()),
    costUsd: v.union(v.null(), v.number()),
    ok: v.boolean(),
    error: v.optional(v.string()),
    runId: v.optional(v.string()),
    projectId: v.optional(v.string()),
    at: timestamp,
  })
    .index("by_run", ["runId"])
    .index("by_step_at", ["step", "at"])
    .index("by_at", ["at"]),

  boards: defineTable({
    ownerId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    name: v.string(),
    type: v.union(v.literal("all"), v.literal("brand"), v.literal("typography"), v.literal("color"), v.literal("layout"), v.literal("custom")),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_owner", ["ownerId"])
    .index("by_project", ["projectId"]),

  references: defineTable({
    ownerId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    boardId: v.optional(v.string()),
    imageUrl: v.string(),
    thumbnailUrl: v.optional(v.string()),
    title: v.optional(v.string()),
    source: referenceSource,
    tags: v.array(v.string()),
    tagTiers: v.optional(v.any()),
    colors: v.array(v.string()),
    mood: v.optional(v.string()),
    style: v.optional(v.string()),
    contentType: v.optional(v.string()),
    era: v.optional(v.string()),
    composition: v.optional(v.string()),
    typography: v.optional(v.string()),
    curationStatus: v.optional(v.union(v.literal("flag"), v.literal("reject"))),
    embedding: v.optional(v.array(v.number())),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_owner", ["ownerId"])
    .index("by_owner_project", ["ownerId", "projectId"])
    .index("by_project", ["projectId"])
    .index("by_source", ["source"])
    .index("by_status", ["curationStatus"]),

  inspirationImages: defineTable({
    source: inspirationSource,
    sourceId: v.string(),
    imageUrl: v.string(),
    thumbnailUrl: v.optional(v.string()),
    title: v.optional(v.string()),
    scoreComposition: v.number(),
    scoreColor: v.number(),
    scoreMood: v.number(),
    scoreUniqueness: v.number(),
    scoreOverall: v.number(),
    gptAnalysis: v.optional(v.any()),
    tags: v.array(v.string()),
    colors: v.array(v.string()),
    mood: v.optional(v.string()),
    style: v.optional(v.string()),
    curationStatus,
    reviewedAt: v.optional(timestamp),
    reviewedBy: v.optional(v.id("users")),
    displayCount: v.number(),
    lastDisplayedAt: v.optional(timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_source", ["source", "sourceId"])
    .index("by_status", ["curationStatus"])
    .index("by_status_score", ["curationStatus", "scoreOverall"])
    .index("by_created", ["createdAt"]),

  inspirationLikes: defineTable({
    userId: v.id("users"),
    imageId: v.id("inspirationImages"),
    feedbackTags: v.array(v.string()),
    likedAt: timestamp,
  })
    .index("by_user", ["userId"])
    .index("by_image", ["imageId"])
    .index("by_user_image", ["userId", "imageId"]),

  inspirationDaily: defineTable({
    userId: v.id("users"),
    dateKey: v.string(),
    imageIds: v.array(v.id("inspirationImages")),
    collection: v.optional(v.string()),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_user", ["userId"])
    .index("by_user_date", ["userId", "dateKey"]),

  inspirationImports: defineTable({
    requestedBy: v.id("users"),
    provider,
    source: v.string(),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("completed"), v.literal("failed")),
    total: v.number(),
    scored: v.number(),
    approved: v.number(),
    error: v.optional(v.string()),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_requested", ["requestedBy"])
    .index("by_provider", ["provider"])
    .index("by_status", ["status"]),

  publishedExports: defineTable({
    ownerId: v.id("users"),
    publicId: v.string(),
    html: v.string(),
    isActive: v.boolean(),
    /** True on rows created alongside a publishedExportMeta entry; absent on pre-migration rows. */
    hasMeta: v.optional(v.boolean()),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_public_id", ["publicId"])
    .index("by_owner", ["ownerId"])
    .index("by_owner_active_meta_created_id", ["ownerId", "isActive", "hasMeta", "createdAt", "publicId"])
    .index("by_active", ["isActive"]),

  // Lightweight metadata index for publishedExports so listOwnerExports and hourly
  // publish rate limiting never read up to 768 KiB HTML bodies into transaction memory.
  publishedExportMeta: defineTable({
    ownerId: v.id("users"),
    publicId: v.string(),
    isActive: v.boolean(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_public_id", ["publicId"])
    .index("by_owner", ["ownerId", "createdAt"])
    .index("by_owner_active_created_id", ["ownerId", "isActive", "createdAt", "publicId"]),

  shareLinks: defineTable({
    ownerId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    shareId: v.string(),
    projectName: v.string(),
    snapshot: v.any(),
    isActive: v.boolean(),
    expiresAt: v.optional(timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_share_id", ["shareId"])
    .index("by_owner", ["ownerId"])
    .index("by_project", ["projectId"])
    .index("by_active", ["isActive"]),

  integrations: defineTable({
    userId: v.id("users"),
    provider,
    encryptedAccessToken: v.optional(v.string()),
    encryptedRefreshToken: v.optional(v.string()),
    tokenVersion: v.number(),
    scopes: v.array(v.string()),
    expiresAt: v.optional(timestamp),
    metadata: v.optional(v.any()),
    createdAt: timestamp,
    updatedAt: timestamp,
    rotatedAt: v.optional(timestamp),
  })
    .index("by_user_provider", ["userId", "provider"])
    .index("by_provider", ["provider"]),

  providerUsage: defineTable({
    provider,
    route: v.string(),
    subjectKey: v.string(),
    userId: v.optional(v.id("users")),
    dayKey: v.string(),
    costCategory: v.union(v.literal("free"), v.literal("standard"), v.literal("expensive")),
    requestCount: v.number(),
    costUnits: v.number(),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_provider_day", ["provider", "dayKey"])
    .index("by_route_day", ["route", "dayKey"])
    .index("by_subject_day", ["subjectKey", "dayKey"])
    .index("by_user_provider_day", ["userId", "provider", "dayKey"]),

  rateLimitBuckets: defineTable({
    bucketKey: v.string(),
    namespace: v.string(),
    subjectKey: v.string(),
    windowStart: timestamp,
    windowEnd: timestamp,
    count: v.number(),
    updatedAt: timestamp,
  })
    .index("by_bucket_key", ["bucketKey"])
    .index("by_namespace_subject", ["namespace", "subjectKey"])
    .index("by_namespace_window", ["namespace", "windowEnd"])
    .index("by_window_end", ["windowEnd"]),

  auditLogs: defineTable({
    actorId: v.optional(v.id("users")),
    actorTokenIdentifier: v.optional(v.string()),
    action: v.string(),
    targetTable: v.optional(v.string()),
    targetId: v.optional(v.string()),
    metadata: v.optional(v.any()),
    ipHash: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    createdAt: timestamp,
  })
    .index("by_actor", ["actorId"])
    .index("by_action", ["action"])
    .index("by_target", ["targetTable", "targetId"])
    .index("by_created", ["createdAt"]),

  waitlistEntries: defineTable({
    email: v.string(),
    status: v.union(v.literal("pending"), v.literal("invited"), v.literal("blocked")),
    source: v.optional(v.string()),
    ipHash: v.optional(v.string()),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_email", ["email"])
    .index("by_status", ["status"])
    .index("by_created", ["createdAt"]),

  agentTokens: defineTable({
    userId: v.id("users"),
    name: v.string(),
    tokenHash: v.string(),
    prefix: v.string(),
    projectId: v.optional(v.id("projects")),
    lastUsedAt: v.optional(timestamp),
    createdAt: timestamp,
    revokedAt: v.optional(timestamp),
    /** When the token stops working. Absent on tokens created before expiry existed: those do not expire. */
    expiresAt: v.optional(timestamp),
  })
    .index("by_user", ["userId"])
    .index("by_project_revoked", ["projectId", "revokedAt"])
    .index("by_hash", ["tokenHash"]),

  // OAuth sign-in for MCP clients (plan 033). Public clients only; tokens are stored as SHA-256 hashes.
  oauthClients: defineTable({
    clientId: v.string(),
    clientName: v.string(),
    redirectUris: v.array(v.string()),
    createdAt: timestamp,
    lastUsedAt: v.optional(timestamp),
  })
    .index("by_client_id", ["clientId"])
    .index("by_created_at", ["createdAt"])
    .index("by_last_used_created_at", ["lastUsedAt", "createdAt"]),

  oauthCodes: defineTable({
    codeHash: v.string(),
    clientId: v.string(),
    userId: v.id("users"),
    projectId: v.optional(v.id("projects")),
    redirectUri: v.string(),
    codeChallenge: v.string(),
    resource: v.optional(v.string()),
    expiresAt: timestamp,
    usedAt: v.optional(timestamp),
  })
    .index("by_hash", ["codeHash"])
    .index("by_expires_at", ["expiresAt"]),

  oauthGrants: defineTable({
    userId: v.id("users"),
    clientId: v.string(),
    clientName: v.string(),
    /** The authorization code that created the grant; a replay of that code revokes it. */
    codeId: v.optional(v.id("oauthCodes")),
    projectId: v.optional(v.id("projects")),
    resource: v.optional(v.string()),
    accessTokenHash: v.string(),
    accessExpiresAt: timestamp,
    refreshTokenHash: v.string(),
    refreshExpiresAt: timestamp,
    createdAt: timestamp,
    lastUsedAt: v.optional(timestamp),
    revokedAt: v.optional(timestamp),
  })
    .index("by_access_hash", ["accessTokenHash"])
    .index("by_refresh_hash", ["refreshTokenHash"])
    .index("by_code", ["codeId"])
    .index("by_user", ["userId"])
    .index("by_project_revoked", ["projectId", "revokedAt"])
    .index("by_refresh_expires_at", ["refreshExpiresAt"]),

  // Every refresh token a grant has rotated away. Presenting one revokes the grant (OAuth 2.1 §4.3.1).
  // Rows are deleted when the grant is revoked; rows of grants that simply expire wait for the cleanup cron
  // noted in plan 033 and match nothing live in the meantime.
  oauthSpentRefreshTokens: defineTable({
    tokenHash: v.string(),
    grantId: v.id("oauthGrants"),
    spentAt: timestamp,
  })
    .index("by_hash", ["tokenHash"])
    .index("by_grant", ["grantId"])
    .index("by_spent_at", ["spentAt"]),

  // Two-way live presence & selection channel beside canvasDocuments (Plan 017).
  // Selection writes here NEVER touch canvasDocuments or bump revision.
  canvasPresence: defineTable({
    projectId: v.id("projects"),
    actor: v.union(v.literal("designer"), v.literal("agent")),
    actorLabel: v.optional(v.string()),
    activeItemId: v.optional(v.string()),
    selectedNodeId: v.optional(v.string()),
    selectedNodeIds: v.optional(v.array(v.string())),
    selectedItemIds: v.optional(v.array(v.string())),
    updatedAt: timestamp,
    expiresAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_project_actor", ["projectId", "actor"])
    .index("by_expires_at", ["expiresAt"]),

  // Short-lived single-use tickets exchanged by embedded IDE / MCP App frames
  // via ConvexCredentials ("embed-ticket") for a real Convex Auth session.
  embedTickets: defineTable({
    ticketHash: v.string(),
    userId: v.id("users"),
    projectId: v.id("projects"),
    hostKind: v.union(
      v.literal("vscode"),
      v.literal("cursor"),
      v.literal("antigravity"),
      v.literal("mcp-app")
    ),
    createdAt: timestamp,
    expiresAt: timestamp,
    consumedAt: v.optional(timestamp),
    sessionId: v.optional(v.id("authSessions")),
  })
    .index("by_ticket_hash", ["ticketHash"])
    .index("by_expires_at", ["expiresAt"]),

  // Server-side project scope bound to an embed authSession created by
  // exchanging an embed ticket. Enforced across Convex queries/mutations and
  // Next.js agent API routes.
  embedSessionScopes: defineTable({
    sessionId: v.id("authSessions"),
    userId: v.id("users"),
    projectId: v.id("projects"),
    hostKind: v.union(
      v.literal("vscode"),
      v.literal("cursor"),
      v.literal("antigravity"),
      v.literal("mcp-app")
    ),
    createdAt: timestamp,
    expiresAt: timestamp,
  })
    .index("by_session", ["sessionId"])
    .index("by_expires_at", ["expiresAt"]),

  // Durable live-component design decisions that survive client disconnects
  // and transfer cleanly across ChatGPT, Claude, Antigravity, and web Studio.
  componentDecisions: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    componentId: v.string(),
    exampleId: v.string(),
    repoKey: v.string(),
    baseSha: v.string(),
    packageRoot: v.string(),
    modulePath: v.string(),
    exportName: v.string(),
    stack: v.union(
      v.literal("react-storybook"),
      v.literal("react-vite"),
      v.literal("react-next"),
      v.literal("react-generic"),
      v.literal("unsupported")
    ),
    adapterStatus: v.union(
      v.literal("indexed"),
      v.literal("live_preview"),
      v.literal("needs_setup"),
      v.literal("source_confirmed"),
      v.literal("unsupported")
    ),
    inventoryHash: v.string(),
    inventory: v.any(),
    revision: v.number(),
    workingScope: v.union(
      v.literal("this-use"),
      v.literal("this-context"),
      v.literal("shared-token"),
      v.literal("all-uses")
    ),
    workingValues: v.any(),
    workingCallSiteMatcher: v.optional(v.string()),
    activeAlternativeId: v.optional(v.string()),
    alternatives: v.any(),
    annotations: v.any(),
    lastIntent: v.optional(v.string()),
    lastSuggested: v.optional(v.any()),
    lastRequestId: v.optional(v.string()),
    currentApprovalId: v.optional(v.string()),
    currentApprovalHash: v.optional(v.string()),
    currentApprovalManifest: v.optional(v.any()),
    approvalHistory: v.optional(v.any()),
    lastOpenedHost: v.optional(v.string()),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_owner", ["ownerId"])
    .index("by_project_component_example", ["projectId", "componentId", "exampleId"]),

  // Separately owner-authorized, revocable cloud implementation jobs pinned
  // to an immutable approvalHash and baseSha with lease fencing and drift checks.
  componentJobs: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    decisionId: v.id("componentDecisions"),
    approvalId: v.string(),
    approvalHash: v.string(),
    baseSha: v.string(),
    observedSha: v.optional(v.string()),
    executor: v.union(
      v.literal("studio-cloud"),
      v.literal("codex-cloud"),
      v.literal("claude-cloud"),
      v.literal("local-agent")
    ),
    idempotencyKey: v.string(),
    state: v.union(
      v.literal("queued"),
      v.literal("claimed"),
      v.literal("working"),
      v.literal("verifying"),
      v.literal("ready_for_review"),
      v.literal("needs_attention"),
      v.literal("cancelled"),
      v.literal("failed")
    ),
    leaseGeneration: v.number(),
    workerId: v.optional(v.string()),
    leaseExpiresAt: v.optional(timestamp),
    revokedAt: v.optional(timestamp),
    revokedBy: v.optional(v.id("users")),
    revokeReason: v.optional(v.string()),
    driftDetected: v.optional(v.boolean()),
    patchDiff: v.optional(v.string()),
    patchDigest: v.optional(v.string()),
    targetFiles: v.optional(v.array(v.string())),
    prUrl: v.optional(v.string()),
    previewUrl: v.optional(v.string()),
    motionEvidence: v.optional(v.any()),
    verificationStatus: v.optional(
      v.union(v.literal("unverified"), v.literal("verified"), v.literal("failed"))
    ),
    verifiedBy: v.optional(v.string()),
    checkSummary: v.optional(v.string()),
    checkpoints: v.any(),
    authorizedBy: v.id("users"),
    authorizedAt: timestamp,
    completedAt: v.optional(timestamp),
    updatedAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_decision", ["decisionId"])
    .index("by_project_idempotency", ["projectId", "idempotencyKey"])
    .index("by_owner", ["ownerId"]),

  // Separate, immutable independent verification records bound to an exact
  // jobId, approvalId, approvalHash, patchDigest, and verificationContractDigest.
  componentJobVerifications: defineTable({
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    jobId: v.id("componentJobs"),
    approvalId: v.string(),
    approvalHash: v.string(),
    verificationContractDigest: v.string(),
    patchDigest: v.string(),
    verifierId: v.string(),
    verdict: v.union(v.literal("verified"), v.literal("unverified"), v.literal("failed")),
    report: v.any(),
    createdAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_job", ["jobId"])
    .index("by_decision", ["decisionId"]),

  // Immutable server-prepared pre-approval verification descriptors bound to exact
  // owner, project, decision, repo/SHA, inventoryHash, revision, scope, target, and context.
  componentApprovalPreparations: defineTable({
    // Optional only for rows written before preparations were bound to saved values.
    intentDigest: v.optional(v.string()),
    projectId: v.id("projects"),
    decisionId: v.id("componentDecisions"),
    ownerId: v.id("users"),
    repoKey: v.string(),
    baseSha: v.string(),
    packageRoot: v.string(),
    modulePath: v.string(),
    exportName: v.string(),
    inventoryHash: v.string(),
    revision: v.number(),
    scope: v.string(),
    callSiteMatcher: v.optional(v.string()),
    targetFiles: v.array(v.string()),
    context: v.any(),
    status: v.union(v.literal("ready"), v.literal("blocked")),
    blockers: v.optional(v.array(v.object({ code: v.string(), message: v.string() }))),
    descriptor: v.optional(v.any()),
    descriptorDigest: v.optional(v.string()),
    createdAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_decision", ["decisionId", "createdAt"]),

  // Persistent, resumable zero-setup repository workspace preparation jobs
  // tracking source fetch, isolated --ignore-scripts dependency install, and discovery.
  repoWorkspacePreparations: defineTable({
    projectId: v.id("projects"),
    ownerId: v.id("users"),
    repoKey: v.string(),
    baseSha: v.string(),
    packageRoot: v.string(),
    state: v.union(
      v.literal("queued"),
      v.literal("fetching_source"),
      v.literal("installing_dependencies"),
      v.literal("discovering_components"),
      v.literal("ready"),
      v.literal("failed"),
    ),
    progressPct: v.number(),
    stepMessage: v.string(),
    steps: v.array(
      v.object({
        id: v.string(),
        label: v.string(),
        status: v.union(
          v.literal("pending"),
          v.literal("running"),
          v.literal("done"),
          v.literal("failed"),
        ),
        detail: v.optional(v.string()),
        startedAt: v.optional(timestamp),
        completedAt: v.optional(timestamp),
      }),
    ),
    depsFingerprint: v.optional(v.string()),
    stack: v.optional(v.string()),
    componentCount: v.optional(v.number()),
    stylePaths: v.optional(v.array(v.string())),
    discoveredProviders: v.optional(v.array(v.string())),
    attemptCount: v.number(),
    lastErrorCode: v.optional(v.string()),
    lastErrorMessage: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
    startedAt: timestamp,
    completedAt: v.optional(timestamp),
    updatedAt: timestamp,
  })
    .index("by_project", ["projectId"])
    .index("by_project_revision", ["projectId", "repoKey", "baseSha", "packageRoot"])
    .index("by_owner", ["ownerId"]),
});
