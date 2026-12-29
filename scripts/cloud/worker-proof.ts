import { strict as assert } from "node:assert";
import { runWorker, type AuthorizedWorker } from "../../lib/cloud/worker";
import { cloudSession, type CloudServices } from "../../lib/cloud/session";
import { sampleOptions } from "./runner";
import type { CloudRecord } from "../../lib/cloud/store";

async function proof() {
  const link = {
    repoKey: "sample/tea",
    repoId: 8,
    baseSha: "f".repeat(40),
    rootPath: "",
    branch: "main",
    installationId: 1,
  };
  const request = { sessionId: "example", jobId: "queue-1", revision: 2 };
  let saved: CloudRecord = {
    link,
    undo: [],
    redo: [],
    session: {
      ...link,
      sessionId: request.sessionId,
      projectId: "tea",
      taskId: "a",
      revision: 2,
      scope: "instance",
      intent: "checkout",
      preference: "visual",
      dismissed: false,
      route: "/",
      theme: "light",
      reducedMotion: false,
      status: "waiting_for_agent",
      consented: true,
      canUndo: false,
      canRedo: false,
      notes: [],
      options: [],
      activeId: null,
      availablePaths: ["src/Checkout.jsx"],
      publicationEnabled: false,
      paths: ["src/Checkout.jsx"],
      selection: { selector: "#buy", label: "Buy", x: 0, y: 0, width: 4, height: 4 },
      plan: { command: "fixture", install: "fixture", digest: "a".repeat(64) },
    },
  };
  const initial = structuredClone(saved);
  const proposals = sampleOptions("vite");
  const services: CloudServices = {
    origin: "http://localhost",
    projectId: "tea",
    role: "agent",
    plan: () => {
      throw new Error();
    },
    head: async () => link.baseSha,
    runner: {
      render: async () => {
        throw new Error();
      },
    },
    source: async () => ({ "src/Checkout.jsx": Buffer.from(proposals[0].edits[0].find) }),
    store: {
      async read() {
        return { record: structuredClone(saved), link, preference: "visual" };
      },
      async write(change) {
        assert.equal(saved.session.revision, change.expected);
        saved = structuredClone(change.record);
      },
    },
  };
  let granted = false;
  const provider: AuthorizedWorker = {
    authorized: async () => granted,
    generate: async ({ jobId }) => {
      assert.equal(jobId, request.jobId);
      return proposals;
    },
  };
  const run = (actor = provider) => runWorker(services, actor, request, new AbortController().signal);
  await assert.rejects(run(), /authorization/);
  assert.deepEqual(initial, saved);
  granted = true;
  saved.session.dismissed = true;
  await assert.rejects(run(), /authorization/);
  saved.session.dismissed = false;
  const dead = {
    ...provider,
    generate: async () => {
      throw new Error("Disconnected");
    },
  };
  await assert.rejects(run(dead), /Disconnected/);
  await assert.rejects(run(), /already running/);
  saved.worker!.expiresAt = 0;
  await run();
  assert.equal(saved.session.options.length, 3);
  assert(!saved.worker);
  saved = structuredClone(initial);
  await assert.rejects(
    run({
      ...provider,
      generate: async () => {
        await cloudSession(services, {
          projectId: "tea",
          sessionId: request.sessionId,
          action: "cancel",
          revision: saved.session.revision,
        });
        return proposals;
      },
    }),
    /authorization changed/,
  );
  assert.equal(saved.session.options.length, 0);
  assert.equal(saved.session.status, "cancelled");
  console.log("PASS worker authorization, lease, disconnect, retry, cancellation and late response");
}
proof().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
