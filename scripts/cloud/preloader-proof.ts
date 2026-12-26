import assert from "node:assert/strict";
import { build } from "esbuild";
import type { Browser } from "playwright";

/** Mount the real opening hook under the root preloader. Count fetch attempts
 * here, since unmounting can abort a request before a route handler sees it. */
export async function verifyPreloader(browser: Browser) {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `
        import { useEffect } from "react";
        import { createRoot } from "react-dom/client";
        import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
        import { Preloader } from "./components/preloader";
        import { useCloudSession } from "./app/cloud/useCloudSession";

        const visit = window.visit = { mounts: 0, unmounts: 0, tasks: [] };
        window.fetch = async (url, init) => {
          const request = JSON.parse(init.body);
          if (url === "/api/cloud" && request.action === "open") visit.tasks.push(request.taskId);
          return Response.json({ error: "Offline fixture" }, { status: 404 });
        };
        function Project() {
          const { error } = useCloudSession({ projectId: "fixture" });
          useEffect(() => {
            visit.mounts++;
            visit.logoAtMount = !!document.querySelector("svg");
            return () => { visit.unmounts++; };
          }, []);
          return <div>{error}</div>;
        }
        createRoot(document.getElementById("root")).render(
          <PathnameContext.Provider value={location.pathname}>
            <Preloader><div className="h-full"><Project /></div></Preloader>
          </PathnameContext.Provider>
        );`,
    },
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
    bundle: true, jsx: "automatic", write: false,
  });
  const page = await browser.newPage();
  try {
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="root"></div>' })
      : route.abort());
    for (const mode of ["fresh", "returning", "blocked", "embed", "reduced"] as const) {
      await page.emulateMedia({ reducedMotion: mode === "reduced" ? "reduce" : "no-preference" });
      await page.goto("https://studio.invalid" + (mode === "embed" ? "/embed/canvas" : "/cloud"));
      await page.evaluate(mode => {
        if (mode !== "returning") sessionStorage.clear();
        if (mode === "blocked") Object.defineProperty(window, "sessionStorage", {
          get() { throw new DOMException("Storage denied", "SecurityError"); },
        });
      }, mode);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      await page.getByText("Offline fixture").waitFor();
      const logo = page.locator("svg");
      if (mode === "fresh") {
        await logo.waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => sessionStorage.getItem("studio-os:preloader-shown")), "1");
      } else {
        assert.equal(await logo.count(), 0, mode + " skips the animation");
      }
      const visit = await page.evaluate<{
        mounts: number; unmounts: number; tasks: string[]; logoAtMount: boolean;
      }>("window.visit");
      assert.equal(visit.tasks.length, 1, mode + " open attempts: " + JSON.stringify(visit));
      assert.ok(visit.tasks[0]);
      assert.equal(visit.mounts, 1, mode);
      assert.equal(visit.unmounts, 0, mode);
      if (mode === "fresh") assert.ok(visit.logoAtMount, "the project opens under the first animation");
      if (mode === "embed") assert.ok(!visit.logoAtMount, "the embed never mounts an overlay");
      assert.deepEqual(errors, []);
    }
    console.log("PASS one cloud open per visit across first load, reload, blocked storage, embed and reduced motion");
  } finally {
    await page.close();
  }
}
