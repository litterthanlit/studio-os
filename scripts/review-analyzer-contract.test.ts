/** Copy into scripts/ on #188 after applying the analyzer new-files patch.
 * Local regression checks. No external files, credentials, or API calls needed. */
import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeComponentInventory,
  analyzeComponentStatic,
  guardAiSuggestedControls,
} from "../lib/components/analyzer";
import {
  validateBindingValues,
  computePreviewOverrides,
} from "../lib/components/live-component-controls";

const base = {
  repoKey: "sample/inbox",
  commitSha: "c".repeat(40),
  modulePath: "src/Tag.tsx",
  exportName: "Tag",
};
const plain =
  'export function Tag({tone="soft"}:{tone?:"soft"|"loud"}) {return <span>{tone}</span>}';
const entry = (content: string) => ({ path: base.modulePath, content });
const tone = "prop:tone";
const sample = (
  content = plain,
  extra: { path: string; content: string }[] = [],
) => analyzeComponentInventory({ ...base, files: [entry(content), ...extra] });

test("Control — discover a public string union and its explicit default", () => {
  const item = sample().bindings.find((b) => b.id === tone);
  assert.deepEqual(item?.options, ["soft", "loud"]);
  assert.equal(item?.defaultValue, "soft");
});

test("Unordered source enumeration must not change the inventory identity", () => {
  const files = [
    entry(plain),
    {
      path: "src/one.css",
      content:
        '[data-material="matte"]{--opacity:.5} [data-material="gloss"]{--opacity:1}',
    },
    {
      path: "src/two.css",
      content:
        '[data-mode="print"]{--ink:black} [data-mode="screen"]{--ink:blue}',
    },
  ];
  const render = (source: typeof files) =>
    analyzeComponentInventory({
      ...base,
      files: source,
      context: { material: "matte", mode: "screen" },
    }).inventoryHash;
  assert.equal(render(files), render([...files].reverse()));
});

test("A synthetic example has no tracked this-use target in a declaration file", () => {
  const inv = sample(
    'import type {TagProps} from "./types"; export function Tag(p:TagProps){return <span>{p.tone}</span>}',
    [
      {
        path: "src/types.ts",
        content: 'export interface TagProps {tone?:"loud"|"soft"}',
      },
    ],
  );
  const b = inv.bindings.find((b) => b.id === tone);
  assert.ok(b);
  assert.equal(
    b.scopes.find((s) => s.scope === "this-use")?.targetFile,
    undefined,
  );
});

test("Without a mounted fixture and measurement a typed prop cannot promise independent verification", () => {
  const inv = sample(
    'export function Tag({tone="soft"}:{tone?:"soft"|"loud"}) {return null}',
  );
  assert.equal(inv.analysis.capabilities.independentlyVerifiable, false);
  assert.ok(
    !inv.analysis.props.some((b) => b.capabilities.independentlyVerifiable),
  );
});

test("An optional property without a declared default must remain unset in static analysis", () => {
  const a = analyzeComponentStatic({
    ...base,
    files: [
      entry(
        'export function Tag(p:{tone?:"loud"|"soft"}){return <span>{p.tone??"automatic"}</span>}',
      ),
    ],
  });
  const p = a.props.find((b) => b.id === tone);
  assert.ok(p);
  assert.equal(p.defaultValue, undefined);
});

test("Numeric enum changes keep their numeric type or are explicitly unsupported", () => {
  const inv = sample(
    "export function Tag({weight=2}:{weight?:1|2|3}){return <span>{weight}</span>}",
  );
  const b = inv.bindings.find((x) => x.id === "prop:weight");
  assert.ok(b);
  if (b.status === "requires-code" || b.status === "unresolved") return;
  const parsed = validateBindingValues(inv, { "prop:weight": 3 });
  assert.ok(parsed.ok);
  assert.equal(computePreviewOverrides(inv, parsed.sanitized).props.weight, 3);
});

test("A provider used only by a sibling export is not a requirement of the selected Tag", () => {
  const inv = sample(
    'import * as React from "react"; const CartContext=React.createContext(null); ' +
      plain +
      " export function Cart(){const cart=React.useContext(CartContext);return <div>{cart}</div>}",
  );
  assert.ok(
    !inv.contextDimensions.some((c) => c.key === "provider:cart"),
    "Cart provider leaked into Tag",
  );
});

test("A preview control should not be suggested when CSS Modules make that preview unavailable", () => {
  const inv = sample(
    'import styles from "./tag.module.css"; export function Tag({tone="soft"}:{tone?:"soft"|"loud"}) {return <span className={styles[tone]}>Tag</span>}',
    [
      {
        path: "src/tag.module.css",
        content: ".soft {opacity:.5} .loud {opacity:1}",
      },
    ],
  );
  if (inv.analysis.capabilities.previewable) return;
  const guarded = guardAiSuggestedControls(inv.bindings, [
    { bindingId: tone, label: "Tone" },
  ]);
  assert.deepEqual(
    guarded.accepted.map((x) => x.bindingId),
    [],
  );
});
