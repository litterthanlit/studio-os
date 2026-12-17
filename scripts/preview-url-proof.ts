// scripts/preview-url-proof.ts
// Regression proof for lib/repo/preview-url.ts (P1 Bug #16c: Production URL discovery
// when PR Preview deployments push Production off page 1, casing fallbacks, monorepo scoping,
// non-success statuses, SSRF guards, and fatal-error short-circuiting).

import assert from "node:assert/strict";
import type { PublicTransport } from "../lib/render/public-fetch";
import {
  fetchRepoPreviewUrl,
  pickPreviewUrl,
  resolveAccessiblePreviewUrl,
} from "../lib/repo/preview-url";

const publicDns = async () => ["93.184.216.34"];

type MockDeployment = {
  id: number;
  environment: string;
  created_at: string;
  state: string | null;
  environment_url: string | null;
};

function createGithubDeploymentsMock(opts: {
  deployments: MockDeployment[];
  homepage?: string | null;
  caseInsensitiveEnv?: boolean;
  failDeploymentsStatus?: number;
  failDeploymentsFirstStatus?: number;
  throwOnDeployments?: boolean;
  failStatusesStatus?: number;
  failStatusesById?: Record<number, number | "throw">;
  throwOnStatuses?: boolean;
}) {
  const calls: string[] = [];
  let deploymentListAttempts = 0;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const rawUrl = String(input);
    calls.push(rawUrl);
    const parsed = new URL(rawUrl);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });

    if (/^\/repos\/[^/]+\/[^/]+$/.test(parsed.pathname)) {
      return json({ homepage: opts.homepage ?? null });
    }

    if (/^\/repos\/[^/]+\/[^/]+\/deployments$/.test(parsed.pathname)) {
      deploymentListAttempts += 1;
      if (opts.throwOnDeployments) throw new TypeError("network down");
      if (deploymentListAttempts === 1 && opts.failDeploymentsFirstStatus) {
        return json({ message: "transient list error" }, opts.failDeploymentsFirstStatus);
      }
      if (opts.failDeploymentsStatus) {
        return json({ message: "error" }, opts.failDeploymentsStatus);
      }
      const envFilter = parsed.searchParams.get("environment");
      const perPage = Number(parsed.searchParams.get("per_page") ?? "30");
      const filtered = opts.deployments.filter((dep) => {
        if (!envFilter) return true;
        return opts.caseInsensitiveEnv
          ? dep.environment.toLowerCase() === envFilter.toLowerCase()
          : dep.environment === envFilter;
      });
      return json(
        filtered.slice(0, perPage).map(({ id, environment, created_at }) => ({
          id,
          environment,
          created_at,
        })),
      );
    }

    const statusMatch = parsed.pathname.match(/\/deployments\/(\d+)\/statuses$/);
    if (statusMatch) {
      const id = Number(statusMatch[1]);
      const perIdFailure = opts.failStatusesById?.[id];
      if (perIdFailure === "throw") throw new TypeError("isolated status network error");
      if (typeof perIdFailure === "number") {
        return json({ message: "isolated status error" }, perIdFailure);
      }
      if (opts.throwOnStatuses) throw new TypeError("status network down");
      if (opts.failStatusesStatus) {
        return json({ message: "status error" }, opts.failStatusesStatus);
      }
      const dep = opts.deployments.find((d) => d.id === id);
      if (!dep || dep.state === null) return json([]);
      return json([{ state: dep.state, environment_url: dep.environment_url }]);
    }

    return json({ message: "not found" }, 404);
  }) as typeof fetch;

  return { calls, fetchImpl };
}

function makePreviewBurst(count: number, startId = 1000): MockDeployment[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: startId - idx,
    environment: "Preview",
    created_at: new Date(Date.UTC(2026, 11, 20, 12, count - idx, 0)).toISOString(),
    state: "success",
    environment_url: `https://pr-${count - idx}.acme.vercel.app`,
  }));
}

async function main() {
  // 1. 25 PR Preview deployments newer than latest Production deployment (frugal / unauthenticated):
  //    checks unfiltered page 1 first, then falls back to ?environment=Production&per_page=5 and
  //    finds Production with only 1 status call (0 wasted status calls on Previews).
  {
    const deployments: MockDeployment[] = [
      ...makePreviewBurst(25),
      {
        id: 42,
        environment: "Production",
        created_at: "2026-12-01T10:00:00Z",
        state: "success",
        environment_url: "https://acme.example.com",
      },
      {
        id: 41,
        environment: "Production",
        created_at: "2026-11-20T10:00:00Z",
        state: "inactive",
        environment_url: "https://old.acme.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/web",
      token: null,
      homepage: "https://fallback.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://acme.example.com", "frugal: finds Production behind 25 newer PR Previews");
    const listCalls = mock.calls.filter((u) => u.includes("/deployments?"));
    const statusCalls = mock.calls.filter((u) => u.includes("/statuses"));
    assert.deepEqual(
      listCalls,
      [
        "https://api.github.com/repos/acme/web/deployments?per_page=5",
        "https://api.github.com/repos/acme/web/deployments?environment=Production&per_page=5",
      ],
      "frugal: checks unfiltered page 1 then Production-filtered deployments behind 25 Previews",
    );
    assert.equal(statusCalls.length, 1, "frugal: stops at first usable Production success (1 status call, 0 Preview statuses)");
  }

  // 2. 25 PR Preview deployments newer than latest Production deployment (authenticated):
  //    checks unfiltered page 1 then ?environment=Production&per_page=10, resolving only 1 status.
  {
    const deployments: MockDeployment[] = [
      ...makePreviewBurst(25),
      {
        id: 77,
        environment: "Production",
        created_at: "2026-12-02T00:00:00Z",
        state: "success",
        environment_url: "https://prod.acme.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/web",
      token: "ghs_test_token",
      homepage: null,
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://prod.acme.example.com", "authenticated: finds Production behind 25 newer PR Previews");
    const listCalls = mock.calls.filter((u) => u.includes("/deployments?"));
    assert.deepEqual(
      listCalls,
      [
        "https://api.github.com/repos/acme/web/deployments?per_page=10",
        "https://api.github.com/repos/acme/web/deployments?environment=Production&per_page=10",
      ],
      "authenticated: checks unfiltered page 1 then Production-filtered deployments",
    );
    assert.equal(mock.calls.filter((u) => u.includes("/statuses")).length, 1, "authenticated: lazy status check takes 1 status call");
  }

  // 3. Lowercase `environment=production` behind 25 PR Previews -> falls back from Production to production.
  {
    const deployments: MockDeployment[] = [
      ...makePreviewBurst(25),
      {
        id: 55,
        environment: "production",
        created_at: "2026-12-01T09:00:00Z",
        state: "success",
        environment_url: "https://lower-prod.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments, caseInsensitiveEnv: false });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/lower",
      token: null,
      homepage: null,
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://lower-prod.example.com", "lowercase production found behind 25 PR Previews");
    const listCalls = mock.calls.filter((u) => u.includes("/deployments?"));
    assert.deepEqual(
      listCalls,
      [
        "https://api.github.com/repos/acme/lower/deployments?per_page=5",
        "https://api.github.com/repos/acme/lower/deployments?environment=Production&per_page=5",
        "https://api.github.com/repos/acme/lower/deployments?environment=production&per_page=5",
      ],
      "falls back to lowercase environment=production when Production returns empty behind 25 Previews",
    );
  }

  // 4. Case-insensitive backend returning a failed lowercase `production`:
  //    a) Small repo (< per_page) finishes in 1 unfiltered list call without redundant filtered calls.
  //    b) Behind 25 PR Previews, skips redundant environment=production call and never re-fetches seen IDs.
  {
    const deployments: MockDeployment[] = [
      {
        id: 88,
        environment: "production",
        created_at: "2026-12-05T00:00:00Z",
        state: "failure",
        environment_url: "https://broken.example.com",
      },
      {
        id: 87,
        environment: "Preview",
        created_at: "2026-12-04T00:00:00Z",
        state: "success",
        environment_url: "https://preview-87.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments, caseInsensitiveEnv: true });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/ci-backend",
      token: null,
      homepage: null,
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://preview-87.example.com", "falls back to successful Preview when Production failed");
    const listCalls = mock.calls.filter((u) => u.includes("/deployments?"));
    assert.deepEqual(
      listCalls,
      ["https://api.github.com/repos/acme/ci-backend/deployments?per_page=5"],
      "unfiltered page 1 with < per_page items finishes without redundant filtered list calls",
    );
    const id88StatusCalls = mock.calls.filter((u) => u.includes("/deployments/88/statuses"));
    assert.equal(id88StatusCalls.length, 1, "deployment ID 88 status is fetched only once");

    const burstMock = createGithubDeploymentsMock({
      deployments: [
        ...makePreviewBurst(10),
        {
          id: 89,
          environment: "production",
          created_at: "2026-12-01T00:00:00Z",
          state: "failure",
          environment_url: "https://broken-burst.example.com",
        },
      ],
      caseInsensitiveEnv: true,
    });
    const burstUrl = await fetchRepoPreviewUrl({
      fullName: "acme/ci-burst",
      token: null,
      homepage: null,
      fetchImpl: burstMock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(burstUrl, "https://pr-10.acme.vercel.app", "falls back to newest Preview when case-insensitive production failed");
    assert.deepEqual(
      burstMock.calls.filter((u) => u.includes("/deployments?")),
      [
        "https://api.github.com/repos/acme/ci-burst/deployments?per_page=5",
        "https://api.github.com/repos/acme/ci-burst/deployments?environment=Production&per_page=5",
      ],
      "skips redundant environment=production call when environment=Production already returned lowercase production",
    );
    assert.equal(
      burstMock.calls.filter((u) => u.includes("/deployments/89/statuses")).length,
      1,
      "already-seen deployment ID 89 status is fetched only once",
    );
  }

  // 5. No Production environment (Preview-only repo) -> graceful fallback to unfiltered page 1.
  {
    const deployments: MockDeployment[] = [
      {
        id: 20,
        environment: "Preview",
        created_at: "2026-12-06T00:00:00Z",
        state: "success",
        environment_url: "https://preview-only.vercel.app",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/preview-only",
      token: null,
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://preview-only.vercel.app", "Preview-only repo falls back to newest successful Preview");
  }

  // 6. Non-success / failed / inactive / pending / error Production deployments skipped cleanly;
  //    older active success Production deployment behind 25 PR Previews still wins.
  {
    const deployments: MockDeployment[] = [
      ...makePreviewBurst(25),
      {
        id: 505,
        environment: "Production",
        created_at: "2026-12-05T00:00:00Z",
        state: "failure",
        environment_url: "https://failed.example.com",
      },
      {
        id: 504,
        environment: "Production",
        created_at: "2026-12-04T00:00:00Z",
        state: "inactive",
        environment_url: "https://inactive.example.com",
      },
      {
        id: 503,
        environment: "Production",
        created_at: "2026-12-03T00:00:00Z",
        state: "error",
        environment_url: "https://errored.example.com",
      },
      {
        id: 502,
        environment: "Production",
        created_at: "2026-12-02T00:00:00Z",
        state: "pending",
        environment_url: "https://pending.example.com",
      },
      {
        id: 501,
        environment: "Production",
        created_at: "2026-12-01T00:00:00Z",
        state: "success",
        environment_url: "https://active-prod.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/flaky-prod",
      token: null,
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://active-prod.example.com", "skips failure/inactive/error/pending and picks active Production success");
  }

  // 7. All Production deployments non-success (inactive/failed) and no Preview success -> falls back to homepage.
  {
    const deployments: MockDeployment[] = [
      {
        id: 602,
        environment: "Production",
        created_at: "2026-12-05T00:00:00Z",
        state: "failure",
        environment_url: "https://failed.example.com",
      },
      {
        id: 601,
        environment: "Production",
        created_at: "2026-12-04T00:00:00Z",
        state: "inactive",
        environment_url: "https://inactive.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/dead-prod",
      token: "ghs_tok",
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://home.example.com", "all non-success Production deploys fall back cleanly to homepage");
  }

  // 8. SSRF / unsafe URL in newest Production deploy skipped in favor of next public HTTPS Production deploy,
  //    with DNS lookup memoized per URL.
  {
    let dnsCalls = 0;
    const countingDns = async (host: string) => {
      dnsCalls += 1;
      if (host === "internal.example.com") return ["10.0.0.5"];
      return ["93.184.216.34"];
    };
    const deployments: MockDeployment[] = [
      ...makePreviewBurst(25),
      {
        id: 703,
        environment: "Production",
        created_at: "2026-12-05T00:00:00Z",
        state: "success",
        environment_url: "https://internal.example.com",
      },
      {
        id: 702,
        environment: "Production",
        created_at: "2026-12-04T00:00:00Z",
        state: "success",
        environment_url: "http://insecure.example.com",
      },
      {
        id: 701,
        environment: "Production",
        created_at: "2026-12-03T00:00:00Z",
        state: "success",
        environment_url: "https://safe-prod.example.com",
      },
    ];
    const mock = createGithubDeploymentsMock({ deployments });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/ssrf-check",
      token: null,
      homepage: null,
      fetchImpl: mock.fetchImpl,
      lookup: countingDns,
    });
    assert.equal(url, "https://safe-prod.example.com", "skips private IP and HTTP URLs to return public HTTPS Production URL");
    assert.equal(dnsCalls, 2, "memoizes DNS lookups (1 for internal.example.com, 1 for safe-prod.example.com)");
  }

  // 9. Monorepo scoping:
  //    a) Vercel scoped environments ("Production – docs", "Production – web") fall back to unfiltered page 1.
  //    b) Unscoped neutral "Production" does NOT bypass sibling detection for a subfolder app.
  //    c) Target-matching "Production" (host matches app slug) short-circuits in 1 list call.
  {
    const scope = { rootPath: "apps/web", appRoots: ["apps/web", "apps/docs"] };

    // 9a
    const scopedMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 802,
          environment: "Production – docs",
          created_at: "2026-12-06T00:00:00Z",
          state: "success",
          environment_url: "https://docs.acme.com",
        },
        {
          id: 801,
          environment: "Production – web",
          created_at: "2026-12-05T00:00:00Z",
          state: "success",
          environment_url: "https://web.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono",
        token: "tok",
        homepage: "https://acme.com",
        scope,
        fetchImpl: scopedMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://web.acme.com",
      "monorepo subfolder resolves scoped 'Production – web' via unfiltered fallback",
    );

    // 9b
    const neutralWithSiblingMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 812,
          environment: "Production",
          created_at: "2026-12-06T00:00:00Z",
          state: "success",
          environment_url: "https://acme.com",
        },
        {
          id: 811,
          environment: "Production – docs",
          created_at: "2026-12-05T00:00:00Z",
          state: "success",
          environment_url: "https://docs.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono",
        token: null,
        homepage: "https://acme.com",
        scope,
        fetchImpl: neutralWithSiblingMock.fetchImpl,
        lookup: publicDns,
      }),
      null,
      "monorepo subfolder does not guess unscoped neutral Production when a sibling deployment exists",
    );

    // 9c
    const targetMatchMock = createGithubDeploymentsMock({
      deployments: [
        ...makePreviewBurst(25),
        {
          id: 821,
          environment: "Production",
          created_at: "2026-12-01T00:00:00Z",
          state: "success",
          environment_url: "https://web.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono",
        token: null,
        homepage: "https://acme.com",
        scope,
        fetchImpl: targetMatchMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://web.acme.com",
      "monorepo subfolder short-circuits when Production URL explicitly matches target slug",
    );
    assert.deepEqual(
      targetMatchMock.calls.filter((u) => u.includes("/deployments?")),
      [
        "https://api.github.com/repos/acme/mono/deployments?per_page=5",
        "https://api.github.com/repos/acme/mono/deployments?environment=Production&per_page=5",
        "https://api.github.com/repos/acme/mono/deployments?environment=Production%20%E2%80%93%20web&per_page=5",
        "https://api.github.com/repos/acme/mono/deployments?environment=Production%20-%20web&per_page=5",
      ],
      "monorepo subfolder behind 25 Previews checks unfiltered, Production, and scoped Production environments before resolving statuses",
    );
    assert.equal(
      targetMatchMock.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "target-matched monorepo Production resolves in 1 status call",
    );
  }

  // 10. Auth/permission/rate-limit errors (401/403/429) on step 1 stop immediately without wasting fallback calls;
  //     transient 5xx/network errors on listDeployments fall back cleanly (and allow another list call to succeed).
  for (const status of [401, 403, 429]) {
    const mock = createGithubDeploymentsMock({ deployments: [], failDeploymentsStatus: status });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/restricted",
      token: "tok",
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://home.example.com", `HTTP ${status} falls back to homepage`);
    assert.equal(
      mock.calls.filter((u) => u.includes("/deployments?")).length,
      1,
      `HTTP ${status} stops after 1 deployments call (no wasted retries)`,
    );
  }
  {
    const mock = createGithubDeploymentsMock({ deployments: [], failDeploymentsStatus: 503 });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/all-503",
      token: "tok",
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://home.example.com", "all listDeployments 503 falls back cleanly to homepage");
  }
  {
    const mock = createGithubDeploymentsMock({ deployments: [], throwOnDeployments: true });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/offline",
      token: null,
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://home.example.com", "network error on all listDeployments falls back cleanly to homepage");
  }
  {
    const transientListMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 851,
          environment: "Production",
          created_at: "2026-12-01T00:00:00Z",
          state: "success",
          environment_url: "https://recovered.example.com",
        },
      ],
      failDeploymentsFirstStatus: 502,
    });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/transient-list",
      token: null,
      homepage: "https://home.example.com",
      fetchImpl: transientListMock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(
      url,
      "https://recovered.example.com",
      "transient 502 on first listDeployments call does not block subsequent list call from succeeding",
    );
  }

  // 11. Invalid/empty createdAt timestamps never break sorting, and em-dash environment names match.
  {
    const url = await pickPreviewUrl(
      [
        { environment: "Production—site", createdAt: "", state: "success", environmentUrl: "https://no-date.example.com" },
        { environment: "Production—site", createdAt: "2026-12-01T00:00:00Z", state: "success", environmentUrl: "https://dated.example.com" },
      ],
      null,
      publicDns,
    );
    assert.equal(url, "https://dated.example.com", "valid timestamp sorts ahead of empty/invalid createdAt; em-dash matches");
  }

  // 12. Auth/permission/rate-limit errors (401/403/429) on /deployments/:id/statuses short-circuit
  //     immediately without hammering remaining deployments or fallback list calls.
  {
    const multiProd: MockDeployment[] = [
      {
        id: 901,
        environment: "Production",
        created_at: "2026-12-06T00:00:00Z",
        state: "success",
        environment_url: "https://a.example.com",
      },
      {
        id: 902,
        environment: "Production",
        created_at: "2026-12-05T00:00:00Z",
        state: "success",
        environment_url: "https://b.example.com",
      },
      {
        id: 903,
        environment: "Production",
        created_at: "2026-12-04T00:00:00Z",
        state: "success",
        environment_url: "https://c.example.com",
      },
    ];
    for (const status of [401, 403, 429]) {
      const mock = createGithubDeploymentsMock({ deployments: multiProd, failStatusesStatus: status });
      const url = await fetchRepoPreviewUrl({
        fullName: "acme/status-fatal",
        token: null,
        homepage: "https://home.example.com",
        fetchImpl: mock.fetchImpl,
        lookup: publicDns,
      });
      assert.equal(url, "https://home.example.com", `frugal statuses HTTP ${status} falls back to homepage`);
      assert.equal(
        mock.calls.filter((u) => u.includes("/statuses")).length,
        1,
        `frugal statuses HTTP ${status} breaks loop after 1 status call`,
      );
      assert.equal(
        mock.calls.filter((u) => u.includes("/deployments?")).length,
        1,
        `frugal statuses HTTP ${status} skips fallback list calls (only 1 list call)`,
      );
    }

    const authMock = createGithubDeploymentsMock({ deployments: multiProd, failStatusesStatus: 429 });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/status-auth-429",
        token: "tok",
        homepage: "https://home.example.com",
        fetchImpl: authMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://home.example.com",
      "authenticated statuses 429 falls back to homepage",
    );
    assert.equal(
      authMock.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "authenticated statuses 429 stops after 1 status call",
    );
    assert.equal(
      authMock.calls.filter((u) => u.includes("/deployments?")).length,
      1,
      "authenticated statuses 429 skips fallback list calls (only 1 list call)",
    );
  }

  // 13. Codex PR #147 Finding #3: compare exact "Production" and scoped "Production – <app>" deployments
  //     by timestamp before returning a URL (never let an older "Production" beat a newer scoped deploy).
  {
    // 13a. Single-app repo: older "Production" (2025) + newer "Production – web" (2026) -> returns newer scoped URL.
    const singleNewerScoped = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1301,
          environment: "Production",
          created_at: "2025-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://old-prod.example.com",
        },
        {
          id: 1302,
          environment: "Production – web",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://new-web.example.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/single-migrated",
        token: null,
        homepage: "https://home.example.com",
        fetchImpl: singleNewerScoped.fetchImpl,
        lookup: publicDns,
      }),
      "https://new-web.example.com",
      "single-app: newer 'Production – web' (2026) beats older exact 'Production' (2025)",
    );
    assert.equal(
      singleNewerScoped.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "single-app: newer 'Production – web' is checked first and wins in 1 status call",
    );

    // 13b. Single-app repo: newer exact "Production" (2026-06) still beats older "Production – web" (2026-01).
    const singleNewerExact = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1303,
          environment: "Production",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://newer-exact.example.com",
        },
        {
          id: 1304,
          environment: "Production – web",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://older-scoped.example.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/single-exact-newer",
        token: null,
        homepage: null,
        fetchImpl: singleNewerExact.fetchImpl,
        lookup: publicDns,
      }),
      "https://newer-exact.example.com",
      "single-app: newer exact 'Production' beats older 'Production – web'",
    );
    assert.equal(
      singleNewerExact.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "single-app: newer exact 'Production' wins in 1 status call",
    );

    // 13c. Single-app repo with ASCII hyphen "Production - web" newer than older "Production" pushed off page 1.
    const hyphenScoped = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1305,
          environment: "Production - web",
          created_at: "2026-02-01T00:00:00Z",
          state: "success",
          environment_url: "https://hyphen-web.example.com",
        },
        ...makePreviewBurst(5, 1320),
        {
          id: 1306,
          environment: "Production",
          created_at: "2025-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://ancient-prod.example.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/hyphen-scoped",
        token: null,
        homepage: null,
        fetchImpl: hyphenScoped.fetchImpl,
        lookup: publicDns,
      }),
      "https://hyphen-web.example.com",
      "newer 'Production - web' on page 1 beats older 'Production' without needing filtered query",
    );
    assert.equal(hyphenScoped.calls.filter((u) => u.includes("/statuses")).length, 1);

    // 13d. Monorepo (apps/web): newer sibling "Production – docs" is ignored (0 status calls),
    //      newer "Production – web" (2026) beats older target-matched "Production" (2025).
    const monoScope = { rootPath: "apps/web", appRoots: ["apps/web", "apps/docs"] };
    const monoNewerScoped = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1310,
          environment: "Production – docs",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://docs.acme.com",
        },
        {
          id: 1311,
          environment: "Production – web",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://web-v2.acme.com",
        },
        {
          id: 1312,
          environment: "Production",
          created_at: "2025-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://web.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-migrated",
        token: null,
        homepage: "https://acme.com",
        scope: monoScope,
        fetchImpl: monoNewerScoped.fetchImpl,
        lookup: publicDns,
      }),
      "https://web-v2.acme.com",
      "monorepo apps/web: newer 'Production – web' beats older 'Production' while excluding sibling 'Production – docs'",
    );
    assert.equal(
      monoNewerScoped.calls.filter((u) => u.includes("/deployments/1310/statuses")).length,
      0,
      "monorepo apps/web: sibling 'Production – docs' never burns a status call",
    );
    assert.equal(
      monoNewerScoped.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "monorepo apps/web: newer 'Production – web' wins in 1 status call",
    );

    // 13e. Monorepo (apps/web): newer target-matched "Production" (2026-06) still beats older "Production – web" (2026-01).
    const monoNewerExact = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1313,
          environment: "Production",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://web-v3.acme.com",
        },
        {
          id: 1314,
          environment: "Production – web",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://web-v2.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-exact-newer",
        token: "tok",
        homepage: "https://acme.com",
        scope: monoScope,
        fetchImpl: monoNewerExact.fetchImpl,
        lookup: publicDns,
      }),
      "https://web-v3.acme.com",
      "monorepo apps/web: newer target-matched 'Production' beats older 'Production – web'",
    );

    // 13f. Monorepo (apps/web): newer unscoped neutral "Production" (https://acme.com) does NOT beat
    //      older explicit target "Production – web" (https://web.acme.com).
    const monoNeutralVsTarget = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1315,
          environment: "Production",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://acme.com",
        },
        {
          id: 1316,
          environment: "Production – web",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://web.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-neutral-vs-target",
        token: null,
        homepage: "https://acme.com",
        scope: monoScope,
        fetchImpl: monoNeutralVsTarget.fetchImpl,
        lookup: publicDns,
      }),
      "https://web.acme.com",
      "monorepo apps/web: explicit 'Production – web' beats newer unscoped neutral 'Production'",
    );

    // 13g. Monorepo (apps/web): newer unscoped neutral "Production" (https://acme.vercel.app) +
    //      older unscoped hostname-matched sibling "Production" (https://docs.acme.com) -> null.
    const monoNeutralVsHostSibling = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1317,
          environment: "Production",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://acme.vercel.app",
        },
        {
          id: 1318,
          environment: "Production",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://docs.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-neutral-vs-host-sibling",
        token: null,
        homepage: "https://acme.com",
        scope: monoScope,
        fetchImpl: monoNeutralVsHostSibling.fetchImpl,
        lookup: publicDns,
      }),
      null,
      "monorepo apps/web: unscoped neutral Production does not early-return before hostname-matched sibling",
    );

    // 13h. Monorepo (apps/web): newer unscoped neutral "Production" (https://acme.vercel.app) +
    //      older unscoped hostname-matched target "Production" (https://web.acme.com) -> https://web.acme.com.
    const monoNeutralVsHostTarget = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1319,
          environment: "Production",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://acme.vercel.app",
        },
        {
          id: 1320,
          environment: "Production",
          created_at: "2026-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://web.acme.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-neutral-vs-host-target",
        token: null,
        homepage: "https://acme.com",
        scope: monoScope,
        fetchImpl: monoNeutralVsHostTarget.fetchImpl,
        lookup: publicDns,
      }),
      "https://web.acme.com",
      "monorepo apps/web: unscoped hostname-matched target beats newer unscoped neutral Production",
    );
  }

  // 14. Codex PR #147 Finding #5: isolated transient status errors (500/502/503/504 or network error)
  //     on a deployment do NOT abort lookup; remaining older candidates are still checked.
  {
    const threeProd: MockDeployment[] = [
      {
        id: 1401,
        environment: "Production",
        created_at: "2026-12-06T00:00:00Z",
        state: "success",
        environment_url: "https://newest.example.com",
      },
      {
        id: 1402,
        environment: "Production",
        created_at: "2026-12-05T00:00:00Z",
        state: "success",
        environment_url: "https://second.example.com",
      },
      {
        id: 1403,
        environment: "Production",
        created_at: "2026-12-04T00:00:00Z",
        state: "success",
        environment_url: "https://third.example.com",
      },
    ];

    // 14a. Public import: newest deployment status returns 502 -> continues to second and stops there.
    const mock502 = createGithubDeploymentsMock({
      deployments: threeProd,
      failStatusesById: { 1401: 502 },
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/status-502",
        token: null,
        homepage: "https://home.example.com",
        fetchImpl: mock502.fetchImpl,
        lookup: publicDns,
      }),
      "https://second.example.com",
      "public import: 502 on newest deployment status continues to older successful deployment",
    );
    assert.equal(
      mock502.calls.filter((u) => u.includes("/statuses")).length,
      2,
      "stops once older successful deployment is found (does not query 3rd deployment)",
    );

    // 14b. Public import: 503 on #1 + network error on #2 -> continues to #3 and returns its URL.
    const mock503AndNet = createGithubDeploymentsMock({
      deployments: threeProd,
      failStatusesById: { 1401: 503, 1402: "throw" },
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/status-503-net",
        token: null,
        homepage: "https://home.example.com",
        fetchImpl: mock503AndNet.fetchImpl,
        lookup: publicDns,
      }),
      "https://third.example.com",
      "public import: 503 and isolated network error on statuses continue to older successful deployment",
    );
    assert.equal(mock503AndNet.calls.filter((u) => u.includes("/statuses")).length, 3);

    // 14c. Public import: newest "Production – web" returns 502 on page 1, older "Production" is off page 1
    //      behind 4 Previews -> falls through to ?environment=Production and recovers older "Production".
    const crossPage502 = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1410,
          environment: "Production – web",
          created_at: "2026-12-21T00:00:00Z",
          state: "success",
          environment_url: "https://flaky-web.example.com",
        },
        ...makePreviewBurst(4, 1420),
        {
          id: 1411,
          environment: "Production",
          created_at: "2026-12-01T00:00:00Z",
          state: "success",
          environment_url: "https://steady-prod.example.com",
        },
      ],
      failStatusesById: { 1410: 502 },
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/cross-page-502",
        token: null,
        homepage: "https://home.example.com",
        fetchImpl: crossPage502.fetchImpl,
        lookup: publicDns,
      }),
      "https://steady-prod.example.com",
      "public import: 502 on page-1 scoped Production still falls through to older filtered Production",
    );

    // 14d. Authenticated import: 500/504 on statuses also continue to older successful deployment.
    const authTransient = createGithubDeploymentsMock({
      deployments: threeProd,
      failStatusesById: { 1401: 500, 1402: 504 },
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/auth-status-5xx",
        token: "tok",
        homepage: "https://home.example.com",
        fetchImpl: authTransient.fetchImpl,
        lookup: publicDns,
      }),
      "https://third.example.com",
      "authenticated import: transient 500/504 on statuses continue to older successful deployment",
    );
  }

  // 15. PR #147 Round 2 Finding #3: Neutral Production URL on a monorepo subfolder must inspect
  //     unresolved page-1 Preview deployments for sibling hostname evidence before accepting neutral Production.
  {
    const scope = { rootPath: "apps/web", appRoots: ["apps/web", "apps/docs"] };

    // 15a. Unscoped neutral "Production" (https://acme.vercel.app) + unscoped "Preview" whose status
    //      hostname is a sibling app (https://docs-preview-abc.vercel.app) -> rejects neutral Production (null).
    const previewSiblingMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1501,
          environment: "Production",
          created_at: "2026-12-06T00:00:00Z",
          state: "success",
          environment_url: "https://acme.vercel.app",
        },
        {
          id: 1502,
          environment: "Preview",
          created_at: "2026-12-07T00:00:00Z",
          state: "success",
          environment_url: "https://docs-preview-abc.vercel.app",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-preview-sibling",
        token: null,
        homepage: "https://acme.com",
        scope,
        fetchImpl: previewSiblingMock.fetchImpl,
        lookup: publicDns,
      }),
      null,
      "monorepo subfolder rejects neutral Production URL when a page-1 Preview status hostname identifies a sibling app",
    );
    assert.equal(
      previewSiblingMock.calls.filter((u) => u.includes("/deployments/1502/statuses")).length,
      1,
      "inspects unresolved Preview status for sibling evidence before accepting neutral Production",
    );

    // 15b. Unscoped neutral "Production" + neutral "Preview" (no sibling evidence) -> accepts neutral Production.
    const previewNeutralMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1503,
          environment: "Production",
          created_at: "2026-12-06T00:00:00Z",
          state: "success",
          environment_url: "https://acme.vercel.app",
        },
        {
          id: 1504,
          environment: "Preview",
          created_at: "2026-12-07T00:00:00Z",
          state: "success",
          environment_url: "https://pr-42.acme.vercel.app",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-preview-neutral",
        token: null,
        homepage: "https://acme.com",
        scope,
        fetchImpl: previewNeutralMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://acme.vercel.app",
      "monorepo subfolder still accepts neutral Production URL when page-1 Previews show no sibling evidence",
    );

    // 15c. Monorepo root (rootPath: "") fast path still takes 0 extra Preview status calls.
    const rootScope = { rootPath: "", appRoots: ["", "apps/docs"] };
    const rootFastPathMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1505,
          environment: "Production",
          created_at: "2026-12-06T00:00:00Z",
          state: "success",
          environment_url: "https://acme.vercel.app",
        },
        {
          id: 1506,
          environment: "Preview",
          created_at: "2026-12-07T00:00:00Z",
          state: "success",
          environment_url: "https://docs-preview-abc.vercel.app",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/mono-root-fast",
        token: null,
        homepage: null,
        scope: rootScope,
        fetchImpl: rootFastPathMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://acme.vercel.app",
      "monorepo root keeps fast path for unscoped Production",
    );
    assert.equal(
      rootFastPathMock.calls.filter((u) => u.includes("/deployments/1506/statuses")).length,
      0,
      "monorepo root makes 0 Preview status calls when unscoped Production succeeds",
    );
  }

  // 16. PR #147 Round 2 Finding #4: Busy monorepo where 20 PR Previews push scoped
  //     "Production – ai-sdk-docs" (and older "Production") off page 1 -> queries scoped
  //     environment and merges/sorts newest-first so newer scoped deploy wins!
  {
    const aiDocsScope = { rootPath: "apps/ai-sdk-docs", appRoots: ["apps/ai-sdk-docs", "apps/web"] };

    // 16a. En-dash "Production – ai-sdk-docs" (2026) beats older "Production" (2025) behind 20 Previews.
    const busyEnDashMock = createGithubDeploymentsMock({
      deployments: [
        ...makePreviewBurst(20, 1650),
        {
          id: 1601,
          environment: "Production – ai-sdk-docs",
          created_at: "2026-06-01T00:00:00Z",
          state: "success",
          environment_url: "https://ai-sdk-docs.vercel.app",
        },
        {
          id: 1602,
          environment: "Production",
          created_at: "2025-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://ai-sdk-docs-legacy.vercel.app",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/ai-mono",
        token: null,
        homepage: "https://acme.com",
        scope: aiDocsScope,
        fetchImpl: busyEnDashMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://ai-sdk-docs.vercel.app",
      "busy repo: newer 'Production – ai-sdk-docs' behind 20 Previews beats older 'Production'",
    );
    assert.deepEqual(
      busyEnDashMock.calls.filter((u) => u.includes("/deployments?")),
      [
        "https://api.github.com/repos/acme/ai-mono/deployments?per_page=5",
        "https://api.github.com/repos/acme/ai-mono/deployments?environment=Production&per_page=5",
        "https://api.github.com/repos/acme/ai-mono/deployments?environment=Production%20%E2%80%93%20ai-sdk-docs&per_page=5",
      ],
      "queries en-dash scoped Production and skips ASCII hyphen fallback once en-dash returns candidates",
    );
    assert.equal(
      busyEnDashMock.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "sorts merged fallback newest-first and wins in 1 status call on newer 'Production – ai-sdk-docs'",
    );

    // 16b. ASCII hyphen "Production - ai-sdk-docs" (2026) beats older "Production" (2025) behind 20 Previews.
    const busyHyphenMock = createGithubDeploymentsMock({
      deployments: [
        ...makePreviewBurst(20, 1690),
        {
          id: 1603,
          environment: "Production - ai-sdk-docs",
          created_at: "2026-07-01T00:00:00Z",
          state: "success",
          environment_url: "https://ai-sdk-docs-hyphen.vercel.app",
        },
        {
          id: 1604,
          environment: "Production",
          created_at: "2025-01-01T00:00:00Z",
          state: "success",
          environment_url: "https://ai-sdk-docs-legacy.vercel.app",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/ai-mono-hyphen",
        token: "tok",
        homepage: null,
        scope: aiDocsScope,
        fetchImpl: busyHyphenMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://ai-sdk-docs-hyphen.vercel.app",
      "busy repo: newer ASCII-hyphen 'Production - ai-sdk-docs' behind 20 Previews beats older 'Production'",
    );
    assert.equal(
      busyHyphenMock.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "ASCII-hyphen fallback sorts newest-first and wins in 1 status call",
    );
  }

  // 17. PR #147 Round 3 P2: vercel/ai scenario where app folder is `apps/docs` (slug `docs`),
  //     page 1 is filled with `Preview – ai-sdk-docs` and sibling `Preview – ai-sdk-ui`, and
  //     Production has a stale Nov 5 `Production – docs` alongside a newer Dec 8
  //     `Production – ai-sdk-docs` -> derives `ai-sdk-docs` from matching Preview, queries
  //     `Production – ai-sdk-docs` (never sibling `Production – ai-sdk-ui`), and returns Dec 8 URL.
  {
    const vercelAiScope = { rootPath: "apps/docs", appRoots: ["apps/docs", "apps/ui"] };

    // 17a. En-dash Preview – ai-sdk-docs + sibling Preview – ai-sdk-ui on page 1.
    const vercelAiMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1710,
          environment: "Preview – ai-sdk-ui",
          created_at: "2026-12-09T12:05:00Z",
          state: "success",
          environment_url: "https://pr-100-ui.vercel.app",
        },
        {
          id: 1709,
          environment: "Preview – ai-sdk-docs",
          created_at: "2026-12-09T12:04:00Z",
          state: "success",
          environment_url: "https://pr-100-docs.vercel.app",
        },
        {
          id: 1708,
          environment: "Preview – ai-sdk-ui",
          created_at: "2026-12-09T12:03:00Z",
          state: "success",
          environment_url: "https://pr-99-ui.vercel.app",
        },
        {
          id: 1707,
          environment: "Preview – ai-sdk-docs",
          created_at: "2026-12-09T12:02:00Z",
          state: "success",
          environment_url: "https://pr-99-docs.vercel.app",
        },
        {
          id: 1706,
          environment: "Preview – ai-sdk-ui",
          created_at: "2026-12-09T12:01:00Z",
          state: "success",
          environment_url: "https://pr-98-ui.vercel.app",
        },
        {
          id: 1705,
          environment: "Production – ai-sdk-ui",
          created_at: "2026-12-09T10:00:00Z",
          state: "success",
          environment_url: "https://ui.ai-sdk.dev",
        },
        {
          id: 1704,
          environment: "Production – ai-sdk-docs",
          created_at: "2026-12-08T10:00:00Z",
          state: "success",
          environment_url: "https://ai-sdk.dev",
        },
        {
          id: 1703,
          environment: "Production – docs",
          created_at: "2026-11-05T10:00:00Z",
          state: "success",
          environment_url: "https://stale-docs.vercel.app",
        },
      ],
    });

    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "vercel/ai",
        token: null,
        homepage: "https://ai-sdk.dev",
        scope: vercelAiScope,
        fetchImpl: vercelAiMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://ai-sdk.dev",
      "vercel/ai apps/docs derives 'Production – ai-sdk-docs' from matching Preview and beats stale Nov 5 'Production – docs'",
    );
    const listCalls = vercelAiMock.calls.filter((u) => u.includes("/deployments?"));
    assert.ok(
      listCalls.includes(
        "https://api.github.com/repos/vercel/ai/deployments?environment=Production%20%E2%80%93%20ai-sdk-docs&per_page=5",
      ),
      "queries 'Production – ai-sdk-docs' derived from target-matching Preview environment",
    );
    assert.ok(
      !listCalls.some((u) => decodeURIComponent(u).includes("ai-sdk-ui")),
      "never queries sibling 'Production – ai-sdk-ui'",
    );
    assert.equal(
      vercelAiMock.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "merges candidates newest-first and resolves Dec 8 'Production – ai-sdk-docs' in 1 status call",
    );

    // 17b. ASCII hyphen `Preview - ai-sdk-docs` preserves hyphen separator when querying Production.
    const hyphenPreviewMock = createGithubDeploymentsMock({
      deployments: [
        ...Array.from({ length: 5 }, (_, idx) => ({
          id: 1760 - idx,
          environment: "Preview - ai-sdk-docs",
          created_at: new Date(Date.UTC(2026, 11, 9, 12, 5 - idx, 0)).toISOString(),
          state: "success" as const,
          environment_url: `https://pr-${5 - idx}-docs.vercel.app`,
        })),
        {
          id: 1751,
          environment: "Production - ai-sdk-docs",
          created_at: "2026-12-08T10:00:00Z",
          state: "success",
          environment_url: "https://hyphen-ai-sdk.dev",
        },
        {
          id: 1750,
          environment: "Production – docs",
          created_at: "2026-11-05T10:00:00Z",
          state: "success",
          environment_url: "https://stale-docs.vercel.app",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "vercel/ai-hyphen",
        token: null,
        homepage: null,
        scope: vercelAiScope,
        fetchImpl: hyphenPreviewMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://hyphen-ai-sdk.dev",
      "preserves ASCII hyphen separator from matching Preview environment to find 'Production - ai-sdk-docs'",
    );
    assert.ok(
      hyphenPreviewMock.calls.includes(
        "https://api.github.com/repos/vercel/ai-hyphen/deployments?environment=Production%20-%20ai-sdk-docs&per_page=5",
      ),
      "queries 'Production - ai-sdk-docs' directly when Preview used ASCII hyphen",
    );
  }

  // 18. PR #147 Round 4 P3: Page 1 has BOTH `Preview – ai-sdk-docs` and `Preview - ai-sdk-docs`
  //     spellings, where `Production – ai-sdk-docs` is older (Nov 5) and `Production - ai-sdk-docs`
  //     is newer (Dec 8) -> keeps both observed environment names, queries both, compares by
  //     deployment timestamp, and returns the Dec 8 URL (while staying frugal when only 1 spelling
  //     was observed).
  {
    const vercelAiScope = { rootPath: "apps/docs", appRoots: ["apps/docs", "apps/ui"] };

    // 18a. Both spellings observed on page 1 -> queries both and newer Dec 8 wins.
    const mixedSpellingsMock = createGithubDeploymentsMock({
      deployments: [
        {
          id: 1810,
          environment: "Preview – ai-sdk-docs",
          created_at: "2026-12-09T12:05:00Z",
          state: "success",
          environment_url: "https://pr-205-docs.vercel.app",
        },
        {
          id: 1809,
          environment: "Preview - ai-sdk-docs",
          created_at: "2026-12-09T12:04:00Z",
          state: "success",
          environment_url: "https://pr-204-docs.vercel.app",
        },
        {
          id: 1808,
          environment: "Preview – ai-sdk-ui",
          created_at: "2026-12-09T12:03:00Z",
          state: "success",
          environment_url: "https://pr-203-ui.vercel.app",
        },
        {
          id: 1807,
          environment: "Preview – ai-sdk-docs",
          created_at: "2026-12-09T12:02:00Z",
          state: "success",
          environment_url: "https://pr-202-docs.vercel.app",
        },
        {
          id: 1806,
          environment: "Preview - ai-sdk-docs",
          created_at: "2026-12-09T12:01:00Z",
          state: "success",
          environment_url: "https://pr-201-docs.vercel.app",
        },
        {
          id: 1805,
          environment: "Production - ai-sdk-docs",
          created_at: "2026-12-08T10:00:00Z",
          state: "success",
          environment_url: "https://dec8-ai-sdk.dev",
        },
        {
          id: 1804,
          environment: "Production – ai-sdk-docs",
          created_at: "2026-11-05T10:00:00Z",
          state: "success",
          environment_url: "https://nov5-ai-sdk.dev",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "vercel/ai-mixed-spellings",
        token: null,
        homepage: "https://ai-sdk.dev",
        scope: vercelAiScope,
        fetchImpl: mixedSpellingsMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://dec8-ai-sdk.dev",
      "mixed spellings: queries both observed 'Production – ai-sdk-docs' and 'Production - ai-sdk-docs' and returns newer Dec 8 URL",
    );
    const mixedListCalls = mixedSpellingsMock.calls.filter((u) => u.includes("/deployments?"));
    assert.ok(
      mixedListCalls.includes(
        "https://api.github.com/repos/vercel/ai-mixed-spellings/deployments?environment=Production%20%E2%80%93%20ai-sdk-docs&per_page=5",
      ),
      "mixed spellings: queries observed en-dash 'Production – ai-sdk-docs'",
    );
    assert.ok(
      mixedListCalls.includes(
        "https://api.github.com/repos/vercel/ai-mixed-spellings/deployments?environment=Production%20-%20ai-sdk-docs&per_page=5",
      ),
      "mixed spellings: also queries observed ASCII-hyphen 'Production - ai-sdk-docs'",
    );
    assert.equal(
      mixedSpellingsMock.calls.filter((u) => u.includes("/statuses")).length,
      1,
      "mixed spellings: sorts merged candidates newest-first and resolves Dec 8 deploy in 1 status call",
    );

    // 18b. Single spelling matching targetSlug ('Preview - docs' only) stays frugal and skips
    //      unobserved 'Production – docs' once 'Production - docs' returns candidates.
    const singleSlugSpellingMock = createGithubDeploymentsMock({
      deployments: [
        ...Array.from({ length: 5 }, (_, idx) => ({
          id: 1860 - idx,
          environment: "Preview - docs",
          created_at: new Date(Date.UTC(2026, 11, 9, 12, 5 - idx, 0)).toISOString(),
          state: "success" as const,
          environment_url: `https://pr-${5 - idx}-docs.vercel.app`,
        })),
        {
          id: 1851,
          environment: "Production - docs",
          created_at: "2026-12-08T10:00:00Z",
          state: "success",
          environment_url: "https://docs-hyphen.example.com",
        },
      ],
    });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/single-slug-spelling",
        token: null,
        homepage: null,
        scope: vercelAiScope,
        fetchImpl: singleSlugSpellingMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://docs-hyphen.example.com",
      "single observed spelling matching targetSlug resolves 'Production - docs'",
    );
    const singleSlugListCalls = singleSlugSpellingMock.calls.filter((u) => u.includes("/deployments?"));
    assert.deepEqual(
      singleSlugListCalls,
      [
        "https://api.github.com/repos/acme/single-slug-spelling/deployments?per_page=5",
        "https://api.github.com/repos/acme/single-slug-spelling/deployments?environment=Production&per_page=5",
        "https://api.github.com/repos/acme/single-slug-spelling/deployments?environment=Production%20-%20docs&per_page=5",
      ],
      "single observed spelling matching targetSlug stays frugal and does not query unobserved 'Production – docs'",
    );
  }

  // 19. Login-walled deployment URLs (e.g. Vercel SSO) fall back to verified public repo homepage.
  {
    const probed: string[] = [];
    const transport: PublicTransport = async (url) => {
      probed.push(url);
      if (url === "https://litt-7gwlz2wlr-nicks-projects.vercel.app") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://vercel.com/sso-api?url=https%3A%2F%2Flitt-7gwlz2wlr-nicks-projects.vercel.app%2F" },
        });
      }
      if (url === "https://littmd.vercel.app") {
        return new Response("<!doctype html><title>Matter UI Gallery</title><main>Hello</main>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url === "https://locked-401.vercel.app") {
        return new Response("<!doctype html><title>Authentication Required</title>", {
          status: 401,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url === "https://wavr-ax3sgg3eg.vercel.app") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://vercel.com/sso-api?url=https%3A%2F%2Fwavr-ax3sgg3eg.vercel.app%2F" },
        });
      }
      if (url === "https://wavr-roan.vercel.app") {
        return new Response("DEPLOYMENT_NOT_FOUND", { status: 404 });
      }
      if (url === "https://public-deploy.example.com") {
        return new Response("<!doctype html><title>Public App</title>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url === "https://hypher.vercel.app") {
        return new Response("<title>Hypher</title>", { headers: { "content-type": "text/html" } });
      }
      if (url === "https://admin.acme.com") {
        return new Response("<!doctype html><title>Admin</title>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    // 19a. Vercel SSO redirect falls back to public homepage (litt.md case)
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://litt-7gwlz2wlr-nicks-projects.vercel.app",
        fallbackHomepage: "https://littmd.vercel.app",
        lookup: publicDns,
        transport,
      }),
      "https://littmd.vercel.app",
      "Vercel SSO-protected deployment URL falls back to public homepage",
    );

    // 19b. 401 deployment falls back to public homepage
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://locked-401.vercel.app",
        fallbackHomepage: "https://littmd.vercel.app",
        lookup: publicDns,
        transport,
      }),
      "https://littmd.vercel.app",
      "401 deployment URL falls back to public homepage",
    );

    // 19c. Dead 404 homepage (wavr case) does not replace primary deployment URL
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://wavr-ax3sgg3eg.vercel.app",
        fallbackHomepage: "https://wavr-roan.vercel.app",
        lookup: publicDns,
        transport,
      }),
      "https://wavr-ax3sgg3eg.vercel.app",
      "dead 404 homepage is rejected and original deployment URL is preserved",
    );

    // 19d. Already-public deployment stays primary without probing homepage
    probed.length = 0;
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://public-deploy.example.com",
        fallbackHomepage: "https://littmd.vercel.app",
        lookup: publicDns,
        transport,
      }),
      "https://public-deploy.example.com",
      "public deployment stays preferred over homepage",
    );
    assert.deepEqual(probed, ["https://public-deploy.example.com"], "public deployment does not probe fallback homepage");

    // 19e. Same URL, GitHub/npm homepage, and non-public/SSRF homepage skip probing cleanly
    probed.length = 0;
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://littmd.vercel.app/",
        fallbackHomepage: "https://littmd.vercel.app",
        lookup: publicDns,
        transport,
      }),
      "https://littmd.vercel.app/",
    );
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://locked-401.vercel.app",
        fallbackHomepage: "https://github.com/litterthanlit/litt.md",
        lookup: publicDns,
        transport,
      }),
      "https://locked-401.vercel.app",
    );
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://locked-401.vercel.app",
        fallbackHomepage: "https://127.0.0.1",
        lookup: async () => ["127.0.0.1"],
        transport,
      }),
      "https://locked-401.vercel.app",
    );
    assert.deepEqual(probed, [], "ineligible or SSRF fallback homepages make zero network probes");

    // 19f. Monorepo subfolder only falls back to a homepage explicitly matching that subfolder
    const monoScope = { rootPath: "apps/admin", appRoots: ["apps/admin", "apps/docs"] };
    probed.length = 0;
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://locked-401.vercel.app",
        fallbackHomepage: "https://littmd.vercel.app",
        scope: monoScope,
        lookup: publicDns,
        transport,
      }),
      "https://locked-401.vercel.app",
      "monorepo subfolder refuses neutral/unmatched root homepage fallback",
    );
    assert.deepEqual(probed, [], "rejected monorepo homepage makes zero probes");
    assert.equal(
      await resolveAccessiblePreviewUrl({
        primaryUrl: "https://locked-401.vercel.app",
        fallbackHomepage: "https://admin.acme.com",
        scope: monoScope,
        lookup: publicDns,
        transport,
      }),
      "https://admin.acme.com",
      "monorepo subfolder allows target-matching homepage fallback",
    );

    // 19g. A public Vercel alias can omit "-web" when no sibling owns the alias.
    const homepage = "https://hypher.vercel.app";
    const appRoots = ["", "extensions/chrome", "hypher-web"];
    const web = { rootPath: "hypher-web", appRoots };
    const chrome = { rootPath: "extensions/chrome", appRoots };
    const locked = "https://locked-401.vercel.app";
    const resolve = (scope: typeof web, fallbackHomepage = homepage) =>
      resolveAccessiblePreviewUrl({ primaryUrl: locked, fallbackHomepage, scope, lookup: publicDns, transport });
    probed.length = 0;
    assert.equal(await resolve(web), homepage);
    assert.deepEqual(probed, [locked, homepage], "both the primary and the exact alias must be checked");
    probed.length = 0;
    assert.equal(await resolve(chrome), locked, "an extension must not inherit the web app's alias");
    assert.equal(await resolve({ ...web, appRoots: [...appRoots, "apps/hypher"] }), locked);
    assert.equal(await resolve({ ...web, appRoots: [...appRoots, "apps/hypher-web"] }), locked);
    assert.equal(await resolve(web, "https://hypher-other.vercel.app"), locked);
    assert.equal(await resolve(web, "https://hypher.vercel.app.example.org"), locked);
    assert.deepEqual(probed, [], "ambiguous and lookalike aliases never trigger a probe");
    assert.equal(await pickPreviewUrl([], homepage, publicDns, chrome), null, "same sibling guard without a deployment");
    assert.equal(await pickPreviewUrl([{
      environment: "Production – chrome",
      environmentUrl: "https://chrome.vercel.app",
      state: "success",
      createdAt: "2026-01-01",
    }], homepage, publicDns, web), homepage, "sibling deployments do not hide the web app's own alias");
  }

  console.log("preview-url proof: 19/19 checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
