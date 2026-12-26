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
    "the render browser has no network: a dead proxy on a port picked at launch, loopback included, and no WebRTC UDP",
    () => {
      const src = source("lib/render/browser.ts");
      assert.ok(src.includes("--proxy-bypass-list=<-loopback>"), "loopback does not bypass the proxy");
      assert.ok(src.includes("--proxy-server=http://127.0.0.1:${sinkPort}"), "all traffic goes to the local sink");
      // The sink port is chosen at launch, never a fixed port another process could own.
      assert.match(src, /sink\.listen\(0, "127\.0\.0\.1"/, "the sink listens on a port the OS picks");
      assert.doesNotMatch(src, /--proxy-server=http:\/\/127\.0\.0\.1:\d/, "no fixed proxy port");
      assert.ok(src.includes('"--webrtc-ip-handling-policy=disable_non_proxied_udp"'), "WebRTC sends no UDP outside the proxy");
      for (const browser of [src, source("lib/cloud/runner/tools/launch.mjs")]) {
        assert.ok(browser.includes('"--force-webrtc-ip-handling-policy=disable_non_proxied_udp"'), "headless shell enforces the non-proxied UDP policy");
        assert.doesNotMatch(browser, /\.\.\.[\w.]+\.args\s*[,)]/, "never blindly pass the packaged browser's insecure defaults");
      }
      assert.ok(!src.includes("proxyLaunchArgs"), "the environment's proxy is not handed to the browser");
      // Only data: and about:blank reach the browser's own loader; everything else is fetched by the server.
      assert.equal(src.split("await request.continue()").length - 1, 1, "await request.continue() appears exactly once");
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
        "import-html",
        "check-taste",
        "design-brief",
        "submit-design",
        "render",
        "presence",
        "references",
        "critique-design",
        "repo-index",
        "repo-file",
      ];
      for (const route of routes) {
        assert.match(source(`app/api/agent/${route}/route.ts`), /subjectKey:\s*agentRateLimitSubject\(/, route);
      }
    },
  ],
  [
    "agent project routes reuse the earlier auth result",
    () => {
      for (const route of [
        "canvas",
        "generate-screen",
        "generate-screen-set",
        "review-implementation",
        "screen-design",
        "import-html",
        "check-taste",
        "design-brief",
        "submit-design",
        "render",
        "presence",
        "references",
        "critique-design",
        "repo-index",
        "repo-file",
      ]) {
        assert.match(
          source(`app/api/agent/${route}/route.ts`),
          /authorizeAgentProjectAccess\(req, projectId, preAuth\)/,
          route,
        );
      }
    },
  ],
  [
    "agent submit-design and render routes sanitize tree styles",
    () => {
      for (const route of ["submit-design", "render"]) {
        assert.match(source(`app/api/agent/${route}/route.ts`), /sanitizeTreeStyles\(/, route);
      }
    },
  ],
  [
    "HTML import authenticates first, loads locked down, and never evaluates the selector as code",
    () => {
      const route = source("app/api/agent/import-html/route.ts");
      const authAt = route.indexOf("authorizeAgentRequest(req)");
      const guardAt = route.indexOf("readGuardedJson<");
      assert.ok(authAt >= 0 && guardAt > authAt, "authorizeAgentRequest( comes before readGuardedJson<");
      const pipeline = source("lib/import/import-html.ts");
      assert.match(pipeline, /lockDownPage\(/, "the import page is locked down");
      assert.match(pipeline, /withRenderCsp\(/, "the import page carries the render content policy");
      assert.doesNotMatch(pipeline, /evaluate\(\s*`/, "import-html.ts evaluates no template string");
      const converter = source("lib/import/html-to-design.ts");
      assert.doesNotMatch(converter, /evaluate\(\s*`/, "html-to-design.ts builds no evaluated source in a template string");
      assert.match(converter, /page\.evaluate\(fn as \(selector: string\) => unknown, selector\)/, "the selector is an evaluate argument");
    },
  ],
  [
    "the taste check takes no taste from the caller and logs no page content",
    () => {
      const src = source("app/api/agent/check-taste/route.ts");
      const loader = source("lib/taste-check/load-page.ts");
      assert.match(src, /authorizeAgentRequest\([\s\S]*readGuardedJson</);
      assert.doesNotMatch(src, /readGuardedJson<\{[^}]*tasteProfile/);
      assert.doesNotMatch(src, /resolveAgentDesignState/);
      assert.doesNotMatch(src, /console\.\w+\([^)]*\b(html|rootSelector|text)\b/);
      assert.match(loader, /lockDownPage\(/);
      assert.match(loader, /withRenderCsp\(/);
      assert.doesNotMatch(loader, /\$\{[^}]*rootSelector/);
    },
  ],
  [
    "agent generation, critique, visual review, and claude-panel routes consume daily caps",
    () => {
      for (const route of ["generate-screen", "generate-screen-set", "request-design"]) {
        assert.match(source(`app/api/agent/${route}/route.ts`), /await consumeAgentDailyCaps\(/, route);
      }
      for (const route of ["critique-design", "review-implementation", "visual-review"]) {
        assert.match(
          source(`app/api/agent/${route}/route.ts`),
          /await consumeAgentDailyCritiqueCaps\(/,
          route,
        );
      }
      const reviewImpl = source("app/api/agent/review-implementation/route.ts");
      const dailyAt = reviewImpl.indexOf("await consumeAgentDailyCritiqueCaps(");
      const keepAliveAt = reviewImpl.indexOf("keepAliveJson(");
      assert.ok(
        dailyAt > 0 && keepAliveAt > dailyAt,
        "review-implementation checks daily caps before keepAliveJson starts HTTP 200 streaming",
      );

      const claudePanel = source("app/api/claude-panel/route.ts");
      assert.match(claudePanel, /await consumeClaudePanelDailyCaps\(/, "claude-panel");
      const panelDailyAt = claudePanel.indexOf("await consumeClaudePanelDailyCaps(");
      const panelStreamAt = claudePanel.indexOf("new ReadableStream");
      assert.ok(
        panelDailyAt > 0 && panelStreamAt > panelDailyAt,
        "claude-panel checks daily caps before opening the SSE stream",
      );
    },
  ],
  [
    "expensive agent and claude-panel routes enforce per-caller inFlight concurrency locks",
    () => {
      const routes = [
        "app/api/claude-panel/route.ts",
        "app/api/agent/review-implementation/route.ts",
        "app/api/agent/visual-review/route.ts",
        "app/api/agent/critique-design/route.ts",
        "app/api/agent/render/route.ts",
        "app/api/agent/check-taste/route.ts",
        "app/api/agent/import-html/route.ts",
      ];
      for (const file of routes) {
        const src = source(file);
        assert.match(src, /\bconst inFlight = new (Map|Set)</, `${file}: module-level inFlight lock`);
        assert.match(src, /\binFlight\.(get|has)\(/, `${file}: checks inFlight before running`);
        assert.match(src, /\binFlight\.(set|add)\(/, `${file}: marks caller inFlight`);
        assert.match(src, /\binFlight\.delete\(/, `${file}: clears inFlight slot`);
        assert.match(src, /\bfinally\s*\{/, `${file}: releases inFlight in finally`);
        assert.match(src, /status:\s*429/, `${file}: returns 429 on concurrent inFlight collision`);
      }
      const claudePanel = source("app/api/claude-panel/route.ts");
      assert.ok(
        claudePanel.indexOf("inFlight.get(") < claudePanel.indexOf("await consumeClaudePanelDailyCaps("),
        "claude-panel checks inFlight before consuming daily caps",
      );
      const reviewImpl = source("app/api/agent/review-implementation/route.ts");
      assert.match(
        reviewImpl,
        /keepAliveJson\(async \(\) => \{[\s\S]*finally\s*\{[\s\S]*releaseSlot\(\)/,
        "review-implementation releases inFlight inside keepAliveJson finally",
      );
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
    "benchmark judge pair ids are server-controlled and unique per call, never caller-supplied or only set and caseId",
    () => {
      const src = source("app/api/benchmark/judge/route.ts");
      assert.doesNotMatch(src, /pairId:\s*`\$\{body\.set\}:\$\{body\.caseId\}`/);
      assert.doesNotMatch(src, /\b(body|guarded\.body)\s*\??\.\s*pairId\b/);
      assert.match(
        src,
        /const pairId = pairIdForPairing\(benchmarkPairId\(input\.set, input\.caseId, input\.runId, pairNonce\(\)\), rawArm\.pairing\);/,
      );
      assert.match(src, /const parsed = parseJudgeInput\(body\);\s*if \(!parsed\.ok\) return NextResponse\.json\(\{ error: parsed\.error \}, \{ status: 400 \}\);/);
      const input = source("lib/benchmark/judge-input.ts");
      assert.doesNotMatch(input, /\brecord\.pairId\b/);
      assert.match(input, /!isBenchmarkSlug\(set\) \|\| !isBenchmarkSlug\(caseId\)/);
    },
  ],
  [
    "benchmark raw route enforces 2,000-char prompt cap, <= 6 reference cap on both html and designnode branches, and accepts only mode html or designnode",
    () => {
      const src = source("app/api/benchmark/raw/route.ts");
      const gateAt = src.indexOf("await guardBenchmarkRoute(req)");
      const modeAt = src.indexOf("const mode = parseRawMode(guarded.body.mode);");
      assert.ok(modeAt > gateAt && gateAt > 0, "mode is parsed after the gate");
      assert.match(
        src,
        /const prompt = String\(guarded\.body\.prompt \?\? ""\)\.trim\(\)\.slice\(0, 2000\);/,
        "2,000-char prompt cap on /api/benchmark/raw",
      );
      assert.equal(
        (src.match(/guarded\.body\.prompt\b/g) ?? []).length,
        1,
        "guarded.body.prompt is only read through the 2,000-char cap",
      );
      assert.match(
        src,
        /const references = \(guarded\.body\.references \?\? \[\]\)\.filter\(\(url\) => typeof url === "string"\)\.slice\(0, 6\);/,
        "reference count cap (<= 6) on /api/benchmark/raw",
      );
      assert.equal(
        (src.match(/guarded\.body\.references\b/g) ?? []).length,
        1,
        "guarded.body.references is only read through the <= 6 cap",
      );
      const imageBlockMaps = src.match(/references\.map\(\(url\) => imageUrlBlock\(url, "low"\)\)/g) ?? [];
      assert.equal(imageBlockMaps.length, 2, "both designnode and html branches use the capped references array");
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
    "benchmark judge renders and stores only validated, sanitized caller trees (rawTree, harnessedTree)",
    () => {
      const src = source("app/api/benchmark/judge/route.ts");
      // Neither caller tree is read from the body: both come from parseJudgeInput.
      assert.doesNotMatch(src, /\b(body|guarded\.body)\s*\??\.\s*(rawTree|harnessedTree)\b|\[\s*["'`](rawTree|harnessedTree)["'`]\s*\]|\{[^}]*\b(rawTree|harnessedTree)\b[^}]*\}\s*=\s*(body|guarded)/);
      assert.doesNotMatch(src, /validateAndNormalizeDesignTree\(|sanitizeTreeStyles\(|structuredClone\(body/, "the route prepares no tree of its own");
      assert.match(src, /const rawArm = input\.raw;/);
      assert.match(src, /const harnessedTree = input\.harnessedTree;/);
      // Every tree the route renders is one of the two prepared trees.
      const rendered = [...src.matchAll(/renderDesignTree\(([^,]+),/g)].map((match) => match[1]);
      assert.deepEqual(rendered.sort(), ["harnessedTree", "rawArm.tree"], "renderDesignTree only on prepared trees");
      const input = source("lib/benchmark/judge-input.ts");
      assert.match(
        input,
        /export function prepareCallerTree\(raw: unknown\)[^\n]*\{\n\s*if \(exceedsMaxTreeDepth\(raw\)\) \{[\s\S]*?\}\s*const validated = validateAndNormalizeDesignTree\(structuredClone\(raw\)\);\s*if \(!validated\.ok\) return validated;\s*return \{ ok: true, tree: sanitizeTreeStyles\(validated\.tree\) \};\s*\}/,
      );
      // parseCallerTree: shape, iterative depth guard, size, then prepareCallerTree, and it returns only the prepared tree.
      assert.match(
        input,
        /function parseCallerTree\(value: unknown, field: "rawTree" \| "harnessedTree"\)[^\n]*\{\n\s*if \(!isPlainObject\(value\)\) return[^\n]*\n\s*if \(exceedsMaxTreeDepth\(value\)\) \{[\s\S]*?\}\s*if \(new TextEncoder\(\)\.encode\(JSON\.stringify\(value\)\)\.length > CALLER_TREE_MAX_BYTES\) \{[\s\S]*?const prepared = prepareCallerTree\(value\);\s*if \(!prepared\.ok\) return[^\n]*\n\s*return prepared;\s*\}/,
      );
      assert.match(input, /const prepared = parseCallerTree\(record\.rawTree, "rawTree"\);\s*if \(!prepared\.ok\) return prepared;\s*return \{ ok: true, arm: \{ pairing, tree: prepared\.tree \} \};/);
      assert.match(input, /const harnessed = parseCallerTree\(record\.harnessedTree, "harnessedTree"\);\s*if \(!harnessed\.ok\) return harnessed;/);
      assert.match(input, /harnessedTree: harnessed\.tree \}/);
      // The caller's trees go nowhere else: rawTree's presence check and the one parseCallerTree call each.
      const uses = (input.match(/record\.(rawTree|harnessedTree)\b[^\n]*/g) ?? []).map((line) => line.replace(/\s+/g, " "));
      assert.deepEqual(
        uses.sort(),
        ['record.harnessedTree, "harnessedTree");', "record.rawTree !== undefined;", 'record.rawTree, "rawTree");'],
        "record.rawTree / record.harnessedTree: presence and parseCallerTree only",
      );
      assert.match(input, /CALLER_TREE_MAX_BYTES = 512 \* 1024;/);
      assert.match(source("app/api/agent/submit-design/route.ts"), /exceedsMaxTreeDepth\(tree\)/);
    },
  ],
  [
    "agent tokens enforce expiry on resolve",
    () => {
      const src = source("convex/agentTokens.ts");
      assert.match(src, /expiresAt <= now\(\)/);
    },
  ],
  [
    "OAuth access tokens are routed before the Convex JWT fallthrough on both agent auth paths",
    () => {
      const src = source("lib/agent/agent-api-auth.ts");
      for (const fn of ["authorizeAgentBearerToken", "authorizeAgentRequest"]) {
        const start = src.indexOf(`export async function ${fn}(`);
        assert.ok(start >= 0, `${fn} not found`);
        const end = src.indexOf("\nexport ", start + 1);
        const body = src.slice(start, end === -1 ? undefined : end);
        const oauthBranch = body.indexOf("isAgentOAuthAccessToken(token)");
        const jwtFallthrough = body.indexOf("authorizeConvexJwt(token)");
        const devBypassBranch = body.indexOf("isDevAuthBypassEnabled()");
        assert.ok(oauthBranch >= 0, `${fn} must branch on isAgentOAuthAccessToken`);
        assert.ok(jwtFallthrough > oauthBranch, `${fn} must check sos_oat_ before authorizeConvexJwt`);
        assert.ok(
          devBypassBranch > jwtFallthrough,
          `${fn} must check authorizeConvexJwt before isDevAuthBypassEnabled`,
        );
      }
      assert.match(src, /api\.oauth\.resolveAccessToken/);
    },
  ],
  [
    "OAuth code exchange verifies the PKCE verifier and only accepts public S256 clients",
    () => {
      const convex = source("convex/oauth.ts");
      const exchange = convex.slice(convex.indexOf("export const exchangeCode"), convex.indexOf("export const refresh"));
      assert.match(exchange, /verifyPkceS256\(args\.codeVerifier, row\.codeChallenge\)/);
      assert.match(exchange, /usedAt/);
      const metadata = source("lib/oauth/metadata.ts");
      assert.match(metadata, /code_challenge_methods_supported: \["S256"\]/);
      assert.match(metadata, /token_endpoint_auth_methods_supported: \["none"\]/);
    },
  ],
  [
    "anonymous auth provider is gated behind ENABLE_ANON_DEV_AUTH",
    () => {
      const src = source("convex/auth.ts");
      assert.match(src, /process\.env\.ENABLE_ANON_DEV_AUTH === "true" \? \[Anonymous\] : \[\]/);
      assert.doesNotMatch(src, /^\s*Anonymous,\s*$/m, "Anonymous must not be enabled unconditionally");
    },
  ],
  [
    "server image tagger, intent measure decode, and agent references use SSRF-safe fetchPublicImage",
    () => {
      for (const file of ["lib/ai/tagger.ts", "lib/intent/measure/image.ts"]) {
        const src = source(file);
        assert.match(src, /fetchPublicImage\(/, `${file} must use fetchPublicImage`);
        assert.doesNotMatch(src, /\bawait fetch\(/, `${file} must not call raw fetch()`);
      }
      const agentRefs = source("lib/agent/agent-references.ts");
      assert.match(agentRefs, /\bfetchPublicImage\b/, "lib/agent/agent-references.ts must default to fetchPublicImage");
      assert.doesNotMatch(agentRefs, /\bawait fetch\(/, "lib/agent/agent-references.ts must not call raw fetch()");
    },
  ],
  [
    "next.config.ts sets baseline HTTP security headers",
    () => {
      const src = source("next.config.ts");
      for (const header of [
        "X-Content-Type-Options",
        "X-Frame-Options",
        "Referrer-Policy",
        "Permissions-Policy",
        "Strict-Transport-Security",
      ]) {
        assert.ok(src.includes(header), `next.config.ts missing ${header}`);
      }
    },
  ],
];

for (const [name, check] of checks) {
  check();
  console.log(`ok - ${name}`);
}
