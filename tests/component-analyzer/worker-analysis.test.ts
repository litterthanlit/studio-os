import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { analyzeComponentStatic } from "../../lib/components/analyzer/ts-component-analyzer";
import { unpackPrepared } from "../../lib/components/sandbox/build";

const target = {
  repoKey: "test/ui",
  baseSha: "a".repeat(40),
  packageRoot: "",
  modulePath: "src/Pill.tsx",
  exportName: "Pill",
};
const files = [
  {
    path: target.modulePath,
    content:
      'import styles from "./Pill.module.css"; export function Pill({tone}:{tone:"cool"|"warm"}) { return <button className={styles.pill}>{tone}</button> }',
  },
  {
    path: "src/Pill.module.css",
    content: ".pill { color: blue } .dark { color: green }",
  },
];
const input = { ...target, files, commitSha: target.baseSha };
const analysis = analyzeComponentStatic(input);
const lockSha256 = "b".repeat(64);

function read(metadata: unknown) {
  const bundle = {
    ...target,
    files,
    analysis: metadata,
    lockSha256,
    html: '<!doctype html><script id="studio-preview-state">{}</script>',
  };
  return unpackPrepared(target, {
    lockSha256,
    payload: Uint8Array.from(gzipSync(JSON.stringify(bundle))).buffer,
  });
}

test("A module-local dark class is never offered as a global theme. Missing styles block preview", () => {
  assert.equal(
    analysis.contexts.some((c) => c.key === "theme"),
    false,
  );
  assert.equal(analysis.capabilities.previewable, true);
  assert.equal(analysis.capabilities.independentlyVerifiable, false);
  const missing = analyzeComponentStatic({ ...input, files: [files[0]] });
  assert.equal(missing.capabilities.previewable, false);
  assert.ok(
    missing.diagnostics.some(
      (d) => d.code === "CSS_MODULE_PREVIEW_UNSUPPORTED",
    ),
  );
});

test("The worker cannot redirect a prop to a different source or grant a write scope", () => {
  const [tone] = analysis.props;
  assert.equal(tone.id, "prop:tone");
  const parsed = read({
    ...analysis,
    props: [{ ...tone, scopes: ["all-uses"] }],
  });
  assert.deepEqual(parsed.analysis?.props[0].options, ["cool", "warm"]);
  assert.ok(!("scopes" in parsed.analysis!.props[0]));
  for (const change of [
    { repoKey: "test/other" },
    { commitSha: "c".repeat(40) },
    { packageRoot: "other" },
    { modulePath: "src/Other.tsx" },
    { exportName: "Other" },
    { analyzerVersion: "old" },
    { props: [{ ...tone, id: "css:--ink" }] },
    { props: [tone, tone] },
  ])
    assert.throws(() => read({ ...analysis, ...change }), /INVALID_RESULT/);
});

test("TypeScript path aliases resolve CSS Modules in the same tracked tree as preview", () => {
  const withAlias = analyzeComponentStatic({
    ...input,
    files: [
      ...files.slice(1),
      {
        path: "tsconfig.json",
        content: '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
      },
      {
        ...files[0],
        content: files[0].content.replace(
          "./Pill.module.css",
          "@/Pill.module.css",
        ),
      },
    ],
  });
  assert.equal(withAlias.styleImports[0].resolvedPath, "src/Pill.module.css");
  assert.equal(withAlias.capabilities.previewable, true);
});
