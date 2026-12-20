/**
 * Offline cross-origin iframe proof. Real auth provider, memory token store,
 * API fetch hook, shell and canvas hydration. The Convex transport, Next
 * navigation and editor view are stubbed. See embed-auth-proof for handlers.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright";

const origin = "https://studio-os.test";
const host = "https://fixture.web-sandbox.oaiusercontent.com";

async function bundle() {
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_CONVEX_URL": '"https://fixture.convex.cloud"',
    },
    plugins: [{
      name: "fixture",
      setup(build) {
        build.onResolve({ filter: /^(next\/navigation|\.\/components\/UnifiedCanvasView)$/ },
          ({ path }) => ({ path, namespace: "fixture" }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
          resolveDir: process.cwd(),
          loader: "tsx",
          contents: path === "next/navigation" ? "export const usePathname = () => location.pathname; export const useRouter = () => ({});" : `
            import { useEffect } from "react";
            import { useCanvas } from "@/lib/canvas/canvas-context";
            export function UnifiedCanvasView({ projectId, initialDecisionId, embedConfig }) {
              const { isHydrated, initialReconcileDone } = useCanvas();
              const ready = isHydrated && initialReconcileDone;
              useEffect(() => {
                if (!ready) return;
                fetch("/api/agent/components/preview", { method:"POST" });
                fetch("/api/agent/repo-file", { method:"POST" });
                fetch("https://external.test/api/agent/components/preview");
              }, [ready]);
              if (!ready) return null;
              return <output>{[projectId,initialDecisionId,embedConfig.decisionSeq].join("/")}</output>;
            }`,
        }));
      },
    }],
    stdin: {
      loader: "tsx",
      resolveDir: process.cwd(),
      contents: `
        import { createRoot } from "react-dom/client";
        import { ConvexReactClient } from "convex/react";
        import { getFunctionName } from "convex/server";
        import { StudioConvexProvider } from "./app/convex-provider";
        import { Preloader } from "./components/preloader";
        import { ThemeProvider } from "./components/theme-provider";
        import { EmbedCanvasShell } from "./app/embed/canvas/EmbedCanvasShell";
        import { createEmptyCanvas } from "./lib/canvas/unified-canvas-state";
        const client = ConvexReactClient.prototype;
        let consumed = false;
        client.action = async (name, args) => {
          if (name === "auth:signOut") return;
          if (name !== "auth:signIn" || args.provider !== "embed-ticket" ||
               consumed || args.params.ticket !== "one-use") throw Error("Rejected");
          consumed = true;
          return { tokens: { token: "scoped-token", refreshToken: "fixture" } };
        };
        client.setAuth = async (fetchToken, cb) => cb(await fetchToken({forceRefreshToken:false}) === "scoped-token");
        client.clearAuth = () => {};
        client.mutation = async () => {};
        const responses = {
          "users:current": { _id: "user-1" },
          "projects:getBySlug": { _id: "p1", slug: "demo" },
          "projects:loadCanvas": { state: createEmptyCanvas(), revision: 1, updatedAt: 1, lastSavedAt: 1 },
          "canvasPresence:getForProject": null,
          "designMemory:listPreferences": [],
        };
        client.watchQuery = (fn, { project, decisionId }) => {
          const key = getFunctionName(fn);
          const valid = project === "demo" && (!decisionId || ["d1", "d2"].includes(decisionId));
          const result = key === "embedSessions:resolveCanvas"
            ? (valid ? { projectSlug: "demo" } : null) : responses[key];
          if (result === undefined) throw Error("Unexpected query " + key);
          return { onUpdate: () => () => {}, localQueryResult: () => result };
        };
        const params = new URLSearchParams(location.search);
        createRoot(document.querySelector("main")).render(
          <StudioConvexProvider><ThemeProvider><Preloader>
            <EmbedCanvasShell projectId={params.get("project")} initialDecisionId={params.get("decision")}
              initialHost="mcp-app" devAuthBypass={true} />
          </Preloader></ThemeProvider></StudioConvexProvider>
        );
      `,
    },
  });
  return outputFiles[0].text;
}

async function main() {
  const js = await bundle();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    const calls: Array<[string, string | undefined, string | undefined]> = [];
    page.on("pageerror", error => { console.error(error.message); errors.push(error.message); });
    await page.routeWebSocket("**/*", socket => { errors.push(socket.url()); void socket.close(); });
    await page.addInitScript(`if (window.parent !== window) {
      const denied = () => { throw new DOMException("Storage denied", "SecurityError"); };
      for (const key of ["localStorage", "sessionStorage"]) Object.defineProperty(window, key, { get: denied });
      Object.defineProperty(document, "cookie", { get: denied, set: denied });
    }`);
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === host) return route.fulfill({ contentType: "text/html", body: `
        <script>window.addEventListener("message", e => {
          if (e.origin === "${origin}") document.body.dataset.message = JSON.stringify(e.data);
        })</script><iframe src="${origin}/embed/canvas?project=demo&decision=d1"></iframe>` });
      if (url.pathname === "/embed/canvas") return route.fulfill({
        contentType: "text/html", body: '<main></main><script src="/embed.js"></script>',
      });
      if (url.pathname === "/embed.js") return route.fulfill({ contentType: "text/javascript", body: js });
      if (url.pathname.startsWith("/api/")) {
        const headers = route.request().headers();
        calls.push([url.host + url.pathname, headers.authorization, headers.cookie]);
        return route.fulfill({ json: {}, headers: { "Access-Control-Allow-Origin": "*" } });
      }
      return route.abort();
    });
    const send = async (message: object) => page.locator("iframe").evaluate(
      (frame, args) => (frame as HTMLIFrameElement).contentWindow!.postMessage(args.message, args.origin),
      { message, origin },
    );
    const wait = async (type: string) => {
      await page.waitForFunction(t => JSON.parse(document.body.dataset.message || "{}").type === t, type);
      return JSON.parse((await page.locator("body").getAttribute("data-message"))!);
    };
    await page.goto(host);
    const output = page.frameLocator("iframe").locator("output");
    const ready = { projectId: "demo", decisionId: "d1" };
    assert.deepEqual(await wait("studio-os:embed-ready"), { type: "studio-os:embed-ready", ...ready });
    assert.equal(await output.count(), 0, "production must wait for host authentication");
    // An allowed origin on its own is insufficient. A different window
    // must not redirect the decision shown after the real parent connects.
    const frame = page.frames().find(frame => frame.url().startsWith(origin))!;
    await frame.evaluate(parentOrigin => {
      window.dispatchEvent(new MessageEvent("message", {
        origin: parentOrigin, source: window,
        data: { type: "studio-os:embed-init", hostKind: "mcp-app" },
      }));
      window.dispatchEvent(new MessageEvent("message", {
        origin: parentOrigin, source: window,
        data: { type: "studio-os:navigate", decisionId: "another-project" },
      }));
    }, host);
    await send({ type: "studio-os:embed-init", ticket: "one-use", hostKind: "mcp-app" });
    assert.deepEqual(await wait("studio-os:canvas-ready"), { type: "studio-os:canvas-ready", ...ready });
    assert.equal(await output.textContent(), "demo/d1/0");
    await page.waitForLoadState("networkidle");
    assert.deepEqual(calls.sort(), [
      ["external.test/api/agent/components/preview", undefined, undefined],
      ["studio-os.test/api/agent/components/preview", "Bearer scoped-token", undefined],
      ["studio-os.test/api/agent/repo-file", "Bearer scoped-token", undefined],
    ]);
    for (const [decisionId, seq] of [["d2", 1], ["d2", 2], [null, 3]] as const) {
      await send({ type: "studio-os:navigate", decisionId });
      await output.filter({ hasText: `demo/${decisionId ?? ""}/${seq}` }).waitFor();
    }
    await send({ type: "studio-os:navigate", decisionId: "another-project" });
    await wait("studio-os:embed-error");
    assert.equal(await output.count(), 0);
    await send({ type: "studio-os:sign-out" });
    await wait("studio-os:signed-out");
    assert.deepEqual(errors, []);
    console.log("PASS iframe handshake, authenticated API fetch, navigation and scope rejection without cookies or web storage.");
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
