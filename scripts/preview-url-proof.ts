// scripts/preview-url-proof.ts
// Regression proof for lib/repo/preview-url.ts (P1 Bug #16c: Production URL discovery
// when PR Preview deployments push Production off page 1, casing fallbacks, monorepo scoping,
// non-success statuses, SSRF guards, and fatal-error short-circuiting).

import assert from "node:assert/strict";
import { fetchRepoPreviewUrl, pickPreviewUrl } from "../lib/repo/preview-url";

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
  throwOnDeployments?: boolean;
  failStatusesStatus?: number;
  throwOnStatuses?: boolean;
}) {
  const calls: string[] = [];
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
      if (opts.throwOnDeployments) throw new TypeError("network down");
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
      if (opts.throwOnStatuses) throw new TypeError("status network down");
      if (opts.failStatusesStatus) {
        return json({ message: "status error" }, opts.failStatusesStatus);
      }
      const id = Number(statusMatch[1]);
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
  //    queries ?environment=Production&per_page=5 and finds Production in 1 list + 1 status call.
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
      ["https://api.github.com/repos/acme/web/deployments?environment=Production&per_page=5"],
      "frugal: common Vercel case makes exactly 1 Production-filtered deployments call",
    );
    assert.equal(statusCalls.length, 1, "frugal: stops at first usable Production success (1 status call)");
  }

  // 2. 25 PR Preview deployments newer than latest Production deployment (authenticated):
  //    queries ?environment=Production&per_page=10 and finds Production in 1 list call.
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
      ["https://api.github.com/repos/acme/web/deployments?environment=Production&per_page=10"],
      "authenticated: makes exactly 1 Production-filtered deployments call",
    );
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
        "https://api.github.com/repos/acme/lower/deployments?environment=Production&per_page=5",
        "https://api.github.com/repos/acme/lower/deployments?environment=production&per_page=5",
      ],
      "falls back to lowercase environment=production without needing unfiltered page 1",
    );
  }

  // 4. Case-insensitive backend returning a failed lowercase `production` on step 1 skips duplicate step 2
  //    and never re-fetches deployment statuses for already-seen IDs on unfiltered fallback.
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
      [
        "https://api.github.com/repos/acme/ci-backend/deployments?environment=Production&per_page=5",
        "https://api.github.com/repos/acme/ci-backend/deployments?per_page=5",
      ],
      "skips redundant environment=production call when step 1 already returned lowercase production",
    );
    const id88StatusCalls = mock.calls.filter((u) => u.includes("/deployments/88/statuses"));
    assert.equal(id88StatusCalls.length, 1, "already-seen deployment ID 88 status is fetched only once");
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
    assert.equal(
      targetMatchMock.calls.filter((u) => u.includes("/deployments?")).length,
      1,
      "target-matched monorepo Production takes only 1 list call",
    );
  }

  // 10. Auth/permission/rate-limit/server/network errors on step 1 stop immediately without wasting fallback calls.
  for (const status of [401, 403, 429, 503]) {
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
    const mock = createGithubDeploymentsMock({ deployments: [], throwOnDeployments: true });
    const url = await fetchRepoPreviewUrl({
      fullName: "acme/offline",
      token: null,
      homepage: "https://home.example.com",
      fetchImpl: mock.fetchImpl,
      lookup: publicDns,
    });
    assert.equal(url, "https://home.example.com", "network error falls back cleanly to homepage");
    assert.equal(
      mock.calls.filter((u) => u.includes("/deployments?")).length,
      1,
      "network error stops after 1 deployments call",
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

  // 12. Auth/permission/rate-limit/server/network errors on /deployments/:id/statuses short-circuit
  //     both the frugal loop and steps 2 & 3, falling back immediately to homepage.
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
    for (const status of [401, 403, 429, 503]) {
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
        `frugal statuses HTTP ${status} skips steps 2 & 3 (only 1 list call)`,
      );
    }

    const netErrMock = createGithubDeploymentsMock({ deployments: multiProd, throwOnStatuses: true });
    assert.equal(
      await fetchRepoPreviewUrl({
        fullName: "acme/status-net-err",
        token: null,
        homepage: "https://home.example.com",
        fetchImpl: netErrMock.fetchImpl,
        lookup: publicDns,
      }),
      "https://home.example.com",
      "frugal statuses network error falls back to homepage",
    );
    assert.equal(netErrMock.calls.filter((u) => u.includes("/statuses")).length, 1);
    assert.equal(netErrMock.calls.filter((u) => u.includes("/deployments?")).length, 1);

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
      authMock.calls.filter((u) => u.includes("/deployments?")).length,
      1,
      "authenticated statuses 429 skips steps 2 & 3 (only 1 list call)",
    );
  }

  console.log("preview-url proof: 12/12 checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
