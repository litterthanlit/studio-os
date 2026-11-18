import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();

function source(filePath: string): string {
  return readFileSync(path.join(root, filePath), "utf8");
}

const checks: Array<[string, () => void]> = [
  [
    "canvas compose requires auth, size limit, and durable rate limit",
    () => {
      const src = source("app/api/canvas/compose/route.ts");
      assert.match(src, /readGuardedJson/);
      assert.match(src, /requireAuth:\s*true/);
      assert.match(src, /maxBytes:\s*API_LIMITS\.aiRequestBytes/);
      assert.match(src, /namespace:\s*"canvas-compose"/);
      assert.doesNotMatch(src, /await\s+req\.json\(\)/);
    },
  ],
  [
    "Are.na channel list requires request auth before using the server token",
    () => {
      const src = source("app/api/arena/route.ts");
      assert.match(src, /guardRequest/);
      assert.match(src, /requireAuth:\s*true/);
      assert.match(src, /namespace:\s*"arena"/);
      assert.match(src, /GET\(req:\s*NextRequest\)/);
    },
  ],
  [
    "Are.na channel contents requires request auth before using the server token",
    () => {
      const src = source("app/api/arena/[channelSlug]/route.ts");
      assert.match(src, /guardRequest/);
      assert.match(src, /requireAuth:\s*true/);
      assert.match(src, /namespace:\s*"arena-channel"/);
      assert.match(src, /GET\(\s*req:\s*NextRequest,/);
    },
  ],
  [
    "Lummi search requires request auth before using the server token",
    () => {
      const src = source("app/api/lummi/route.ts");
      assert.match(src, /guardRequest/);
      assert.match(src, /requireAuth:\s*true/);
      assert.match(src, /namespace:\s*"lummi"/);
      assert.match(src, /GET\(req:\s*NextRequest\)/);
    },
  ],
  [
    "waitlist mutation is protected by the internal service secret",
    () => {
      const waitlist = source("convex/waitlist.ts");
      const nextRoute = source("app/api/waitlist/route.ts");
      const convexHttp = source("convex/http.ts");
      assert.match(waitlist, /serviceSecret:\s*v\.string\(\)/);
      assert.match(waitlist, /assertServiceSecret\(args\.serviceSecret\)/);
      assert.match(nextRoute, /serviceSecret/);
      assert.match(convexHttp, /serviceSecret/);
    },
  ],
  [
    "published exports use CSP sandboxing and block scripts",
    () => {
      const src = source("app/published/[id]/route.ts");
      assert.match(src, /Content-Security-Policy/);
      assert.match(src, /sandbox/);
      assert.match(src, /script-src 'none'/);
    },
  ],
  [
    "live canvas entry is UnifiedCanvasPage only",
    () => {
      const src = source("app/canvas-v1/canvas-client.tsx");
      assert.match(src, /export function UnifiedCanvasPage/);
      assert.doesNotMatch(src, /export function CanvasPage/);
      assert.doesNotMatch(src, /CollectView/);
      assert.doesNotMatch(src, /from "\.\/components\/LayersPanel"/);
      assert.doesNotMatch(src, /from "\.\/components\/InspectorPanel"/);
    },
  ],
  [
    "generated preview iframes do not combine scripts with same-origin",
    () => {
      for (const filePath of [
        "app/canvas-v1/components/DesignNodeIframePreview.tsx",
      ]) {
        assert.doesNotMatch(source(filePath), /allow-scripts allow-same-origin/);
      }
    },
  ],
  [
    "server renders lock down the page before loading content",
    () => {
      assert.match(source("lib/render/render.ts"), /lockDownPage\(page/);
    },
  ],
  [
    "the exporter checks link schemes and escapes every inline style",
    () => {
      const src = source("lib/canvas/design-node-to-html.ts");
      assert.match(src, /safeLinkHref\(/);
      assert.doesNotMatch(src, /style="\$\{serializeInlineStyle/);
    },
  ],
  [
    "agent-written trees go through the style filter",
    () => {
      const matches = source("lib/agent/canvas-agent-ops.ts").match(/sanitizeTreeStyles\(/g) ?? [];
      assert.ok(matches.length >= 2, `expected sanitizeTreeStyles( at least twice, found ${matches.length}`);
    },
  ],
  [
    "admin allowlist requires a verified email",
    () => {
      const helpers = source("convex/authHelpers.ts");
      assert.match(helpers, /allowlisted = isVerifiedAllowlistedAdmin\(user, adminEmails\(\)\)/);
      assert.match(helpers, /if \(isVerifiedAllowlistedAdmin\(fresh, adminEmails\(\)\)\)/);
      assert.match(source("convex/authorization.ts"), /allowlisted = isVerifiedAllowlistedAdmin\(user, adminEmails\(\)\)/);
    },
  ],
  [
    "auth redirect compares origins",
    () => {
      assert.doesNotMatch(source("convex/auth.ts"), /redirectTo\.startsWith\(site\)/);
    },
  ],
  [
    "agent routes rate-limit by the authenticated subject",
    () => {
      const routes = [
        "projects",
        "generate-screen",
        "request-design",
        "review-implementation",
        "design-contract",
        "canvas",
        "generate-screen-set",
        "visual-review",
        "screen-design",
        "runs/[id]",
      ];
      for (const route of routes) {
        assert.match(source(`app/api/agent/${route}/route.ts`), /subjectKey:\s*agentRateLimitSubject\(/, route);
      }
    },
  ],
  [
    "agent project routes reuse the earlier auth result",
    () => {
      for (const route of ["canvas", "generate-screen", "generate-screen-set", "review-implementation", "screen-design"]) {
        assert.match(
          source(`app/api/agent/${route}/route.ts`),
          /authorizeAgentProjectAccess\(req, projectId, preAuth\)/,
          route,
        );
      }
    },
  ],
  [
    "agent generation routes consume the daily caps",
    () => {
      for (const route of ["generate-screen", "generate-screen-set", "request-design"]) {
        assert.match(source(`app/api/agent/${route}/route.ts`), /await consumeAgentDailyCaps\(/, route);
      }
    },
  ],
  [
    "MCP endpoint is rate limited per user",
    () => {
      const src = source("app/api/mcp/route.ts");
      assert.match(src, /namespace:\s*"mcp"/);
      assert.match(src, /subjectKey:\s*`user:\$\{actingUserId\}`/);
    },
  ],
  [
    "benchmark routes check the flag and admin before the rate limiter",
    () => {
      const gate = source("lib/benchmark/route-gate.ts");
      assert.match(gate, /env\[BENCHMARK_ROUTES_FLAG\] === "true"/);
      assert.match(gate, /BENCHMARK_ROUTES_FLAG = "STUDIO_OS_BENCHMARK_ROUTES"/);
      assert.match(gate, /if \(!benchmarkRoutesEnabled\(\)\)[\s\S]*?status: 404/);
      assert.match(gate, /api\.authorization\.assertAdmin/);
      assert.match(source("convex/authorization.ts"), /export const assertAdmin = query\([\s\S]*?await requireAdmin\(ctx\)/);
      for (const route of ["raw", "judge", "score"]) {
        const src = source(`app/api/benchmark/${route}/route.ts`);
        const gateAt = src.indexOf("await guardBenchmarkRoute(req)");
        assert.ok(gateAt > 0, `${route}: guardBenchmarkRoute`);
        assert.match(src, /if \(!gate\.ok\) return gate\.response;/, route);
        // One handler, and it is gated: no GET, PUT or helper export beside POST.
        assert.doesNotMatch(src, /export (async )?function (?!POST\b)/, `${route}: only POST is exported`);
        assert.doesNotMatch(src, /export const (GET|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/, `${route}: no handler exported as a const`);
        // Nothing reads the request (body, clone, headers) before the gate has run.
        assert.doesNotMatch(src.slice(0, gateAt), /\breq\s*\./, `${route}: req is not used before the gate`);
        for (const later of ["readGuardedJson<", "keepAliveJson("]) {
          if (src.includes(later)) assert.ok(src.indexOf(later) > gateAt, `${route}: ${later} runs after the gate`);
        }
      }
    },
  ],
  [
    "render probe ?judge=1 is rate limited per user",
    () => {
      const src = source("app/api/render/probe/route.ts");
      assert.match(src, /judge \? \{ rateLimit: \{ namespace: "render-probe-judge", limit: 10,/);
      assert.match(src, /requireAuth: true/);
    },
  ],
  [
    "benchmark judge pair ids are unique per call, never only set and caseId",
    () => {
      const src = source("app/api/benchmark/judge/route.ts");
      assert.doesNotMatch(src, /pairId:\s*`\$\{body\.set\}:\$\{body\.caseId\}`/);
      assert.match(src, /benchmarkPairId\(input\.set, input\.caseId, input\.runId, pairNonce\(\)\)/);
      assert.match(src, /const parsed = parseJudgeInput\(body\);\s*if \(!parsed\.ok\) return NextResponse\.json\(\{ error: parsed\.error \}, \{ status: 400 \}\);/);
      const input = source("lib/benchmark/judge-input.ts");
      assert.match(input, /!isBenchmarkSlug\(set\) \|\| !isBenchmarkSlug\(caseId\)/);
    },
  ],
  [
    "benchmark raw route accepts only mode html or designnode",
    () => {
      const src = source("app/api/benchmark/raw/route.ts");
      const gateAt = src.indexOf("await guardBenchmarkRoute(req)");
      const modeAt = src.indexOf("const mode = parseRawMode(guarded.body.mode);");
      assert.ok(modeAt > gateAt && gateAt > 0, "mode is parsed after the gate");
      assert.match(src, /const mode = parseRawMode\(guarded\.body\.mode\);\s*if \(!mode\) return NextResponse\.json\([^;]*\{ status: 400 \}\);/);
      // Branches read the parsed mode, never the body's.
      assert.doesNotMatch(src, /body\.mode\s*[!=]==/);
      assert.ok(src.indexOf('if (mode === "designnode")') > modeAt, "the designnode branch follows the check");
      for (const later of ["keepAliveJson(", "tracedCompletion(", "callModel("]) assert.ok(src.indexOf(later) > modeAt, `${later} runs after the mode check`);
      const lib = source("lib/benchmark/raw-designnode.ts");
      assert.match(lib, /if \(value === undefined\) return "html";\s*return value === "html" \|\| value === "designnode" \? value : null;/);
    },
  ],
  [
    "benchmark judge renders and stores only a validated, sanitized rawTree",
    () => {
      const src = source("app/api/benchmark/judge/route.ts");
      // The caller's tree is never read from the body: the raw arm comes from parseJudgeInput.
      assert.doesNotMatch(src, /\.rawTree\b|\["rawTree"\]|\{[^}]*\brawTree\b[^}]*\}\s*=\s*(body|guarded)/);
      assert.match(src, /const rawArm = input\.raw;/);
      assert.match(src, /renderDesignTree\(rawArm\.tree,/);
      const input = source("lib/benchmark/judge-input.ts");
      assert.match(
        input,
        /export function prepareCallerTree\(raw: unknown\)[^\n]*\{\n\s*const validated = validateAndNormalizeDesignTree\(structuredClone\(raw\)\);\s*if \(!validated\.ok\) return validated;\s*return \{ ok: true, tree: sanitizeTreeStyles\(validated\.tree\) \};\s*\}/,
      );
      assert.match(input, /const prepared = prepareCallerTree\(record\.rawTree\);/);
      assert.match(input, /return \{ ok: true, arm: \{ pairing, tree: prepared\.tree \} \};/);
      // record.rawTree goes nowhere else but the shape, size and preparation checks.
      const uses = input.match(/record\.rawTree\b[^\n]*/g) ?? [];
      assert.deepEqual(
        uses.map((line) => line.replace(/\s+/g, " ")),
        [
          "record.rawTree !== undefined;",
          "record.rawTree)) return { ok: false, error: \"rawTree must be a JSON object\" };",
          "record.rawTree)).length > RAW_TREE_MAX_BYTES) {",
          "record.rawTree);",
        ],
        "record.rawTree: presence, shape, size, prepareCallerTree only",
      );
      assert.match(input, /RAW_TREE_MAX_BYTES = 512 \* 1024;/);
    },
  ],
];

for (const [name, check] of checks) {
  check();
  console.log(`ok - ${name}`);
}
