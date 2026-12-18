/** Local Git + Chromium, no remote access or hand-authored browser fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildBindingInventory, discoverComponentCatalog } from "../lib/components/live-component-adapter";
import { buildUnifiedDiff, generateScopedPatch } from "../lib/components/live-component-controls";
import {
  buildPreApprovalVerificationDescriptor,
  contextualizeHarness,
  resolveVerificationFixtureBundle,
} from "../lib/components/verification-descriptor";
import { sealDecision } from "../tests/live-component-verifier/contract/decision";
import { verifyLiveComponentCandidate } from "../tests/live-component-verifier/src/verifier";

const modulePath = "Notice.tsx";
const example = "Messages.tsx";
const source = `import { Notice, Language } from "./Notice";
import "./theme.css";
export default function Messages() {
  return (
    <Language.Provider value="en">
      <section>
        <Notice tone="normal">Inbox</Notice>
        <Notice tone="quiet">Archive</Notice>
        <Notice tone="strong">Sent</Notice>
      </section>
    </Language.Provider>
  );
}
`;
const files = [
  {
    path: "package.json",
    content: JSON.stringify({ dependencies: { react: "19.2.3", "react-dom": "19.2.3" } }),
  },
  {
    path: modulePath,
    content: `import {createContext, useContext} from "react"
export const Language = createContext(null)
export function Notice({ tone, children }) {
  if (!useContext(Language)) throw new Error("Missing provider")
  return <article data-tone={tone}>{children}</article>
}`,
  },
  { path: example, content: source },
  {
    path: "theme.css",
    content: `
[data-mode="day"] { --paper: ivory; }
[data-mode="night"] { --paper: navy; }
body { background-color: var(--paper); }
article { background: white; margin: 20px; padding: 22px; }
[data-tone="important"] { background: orange; }
`,
  },
];

async function proof(baseRepoPath: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: baseRepoPath, encoding: "utf8" }).trim();
  git("init", "--quiet");
  for (const file of files) fs.writeFileSync(path.join(baseRepoPath, file.path), file.content);
  git("add", ".");
  git("-c", "user.name=Local", "-c", "user.email=local@example.test", "commit", "-qm", "Example");
  const baseSha = git("rev-parse", "HEAD");
  const repoKey = "proof/mail";
  const packageRoot = ".";
  const catalog = discoverComponentCatalog({ repoKey, packageRoot, commitSha: baseSha, files });
  const component = catalog.components.find((c) => c.modulePath === modulePath && c.exportName === "Notice")!;
  const usage = catalog.examples.find((e) => e.filePath === example && e.componentId === component.id)!;
  const context = { mode: "night" };
  const inventory = buildBindingInventory({
    catalog,
    componentId: component.id,
    exampleId: usage.id,
    files,
    context,
  });
  const callSiteMatcher = '<Notice tone="quiet">Archive</Notice>';
  const values = { "prop:tone": "important" };
  const scope = "this-use" as const;
  const patch = generateScopedPatch({ inventory, files, values, scope, callSiteMatcher });
  assert.ok(patch.ok, !patch.ok ? patch.error : "");
  const input = {
    repoKey,
    baseSha,
    packageRoot,
    modulePath,
    exportName: component.exportName,
    baseRepoPath,
    targetFiles: [example],
    inventory,
    callSiteMatcher,
    values,
    scope,
    nodeModulesDir: fs.realpathSync("node_modules"),
    fixturesRoots: [],
    intendedPreviewDiff: patch.unifiedDiff,
    baselinesDir: path.join(baseRepoPath, "baselines"),
  };
  const ambiguous = await buildPreApprovalVerificationDescriptor({ ...input, callSiteMatcher: "<Notice" });
  assert.ok(!ambiguous.ok && ambiguous.blockers[0]?.code === "AMBIGUOUS_VERIFICATION_TARGET");
  const conflict = await buildPreApprovalVerificationDescriptor({
    ...input,
    values: { "prop:tone": "wrong" },
  });
  assert.ok(!conflict.ok && conflict.blockers[0]?.code === "PREVIEW_INTENT_MISMATCH");
  const extra = await buildPreApprovalVerificationDescriptor({
    ...input,
    targetFiles: [example, modulePath],
  });
  assert.ok(!extra.ok);
  const unsupported = await buildPreApprovalVerificationDescriptor({
    ...input,
    values: { "prop:madeup": "yes" },
  });
  assert.ok(!unsupported.ok);
  assert.ok(!fs.existsSync(input.baselinesDir));

  // A dirty checkout must not influence the selected usage, the expectations, or the mount.
  fs.writeFileSync(path.join(baseRepoPath, example), "throw new Error('dirty checkout');");
  const built = await buildPreApprovalVerificationDescriptor(input);
  assert.ok(built.ok, !built.ok ? JSON.stringify(built.blockers) : "");
  const { descriptor, bundle } = built;
  const target = descriptor.scopeSpec.targetControlId;
  assert.equal(bundle.fixture.controls[target]?.label, "Archive");
  assert.deepEqual(descriptor.scopeSpec.inScopeControlIds, [target]);
  assert.equal(descriptor.scopeSpec.protectedControlIds.length, 2);
  assert.deepEqual(
    descriptor.behaviorAssertions.filter((c) => c.category === "target-effect").map((c) => c.measurement),
    [{ kind: "attribute", name: "data-tone", expected: "important" }],
  );
  assert.deepEqual(
    descriptor.behaviorAssertions
      .filter((c) => c.category === "protected-invariant")
      .map((c) => c.measurement.kind === "attribute" && c.measurement.expected),
    ["normal", "strong"],
  );
  assert.deepEqual(contextualizeHarness(bundle.harness, context), bundle.harness);
  const replay = resolveVerificationFixtureBundle({ ...input, bindingId: "prop:tone", context });
  assert.ok(replay.status === "matched");
  assert.equal(replay.bundle.fixtureDigest, descriptor.fixtureDigest);
  assert.equal(replay.bundle.harnessDigest, descriptor.harnessDigest);
  const day = resolveVerificationFixtureBundle({
    ...input,
    bindingId: "prop:tone",
    context: { mode: "day" },
  });
  assert.ok(day.status === "matched" && day.bundle.harnessDigest !== descriptor.harnessDigest);

  const decision = sealDecision({
    schemaVersion: "live-component-decision/v1",
    approval: {
      approvalId: "approval",
      approvedAt: 1,
      projectId: "local",
      directionId: "example",
      approvedBy: "local",
    },
    repository: { name: repoKey, baseRevision: baseSha },
    sourceIdentity: {
      componentName: component.exportName,
      filePath: modulePath,
      instanceId: descriptor.sourceInstanceId,
      approvedTargetFiles: input.targetFiles,
    },
    exampleState: descriptor,
    scope: { kind: scope, ...descriptor.scopeSpec },
    visualExpectations: descriptor.visualExpectations,
    behaviorAssertions: descriptor.behaviorAssertions,
    protectedConsumers: descriptor.protectedConsumers,
    rationale: descriptor.rationale!,
  });
  const out = process.env.VERIFICATION_INTENT_OUTPUT_DIR;
  const save = (file: string, value: unknown) => {
    if (!out) return;
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(
      path.join(out, file),
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
  };
  save("fixture.json", bundle.fixture);
  save("harness.json", bundle.harness);
  save("decision.json", decision);
  if (out) {
    fs.cpSync(input.baselinesDir, path.join(out, "baselines"), { recursive: true });
    git("bundle", "create", path.resolve(out, "source.bundle"), "HEAD");
  }
  for (const [label, updated] of [
    ["correct", patch.changedFiles[0]!.after],
    ["wrong", patch.changedFiles[0]!.after.replace("important", "other")],
    ["sibling", patch.changedFiles[0]!.after.replace("normal", "other")],
  ] as const) {
    const unifiedDiff = buildUnifiedDiff(example, source, updated);
    const { report } = await verifyLiveComponentCandidate({
      decision,
      fixture: replay.bundle.fixture,
      candidate: {
        label,
        baseRepoPath,
        expectedBaseRevision: baseSha,
        unifiedDiff,
        sharedNodeModulesPath: input.nodeModulesDir,
        harnessFiles: replay.bundle.harness.files,
      },
    });
    save(label + ".report.json", report);
    save(label + ".diff", unifiedDiff);
    const expected = label === "correct" ? "passed" : "failed";
    assert.equal(report.scope.status, expected);
    assert.equal(report.overall, expected);
    if (label === "wrong") assert.equal(report.scope.intendedChanges[0]?.status, "failed");
    if (label === "sibling") assert.equal(report.scope.unintendedChanges[0]?.label, "Inbox");
    console.log("Generated React example", label, report.scope.summary);
  }
  console.log("Passed source, context, target and negative controls.");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "studio-intent-proof-"));
proof(tmp)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
