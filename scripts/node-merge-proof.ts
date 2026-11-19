/**
 * Proof gate — three-way merge of a DesignNode tree by node id and item-level
 * integration (plan 021).
 *
 * Run: npm run proof:node-merge
 */
import assert from "node:assert/strict";
import { stableSerialize } from "../lib/canvas/canvas-content-hash";
import {
  describeMergeConflicts,
  mergeCanvasItems,
  mergeItemContents,
  type CanvasMergeConflict,
} from "../lib/canvas/canvas-merge";
import type { DesignNode } from "../lib/canvas/design-node";
import type { PageNode } from "../lib/canvas/compose";
import type { ArtboardItem, CanvasItem, FrameItem, NoteItem } from "../lib/canvas/unified-canvas-state";
import { flattenTree } from "../lib/sync/node-map";
import { mergeNodeTrees } from "../lib/sync/node-merge";

// ─── Helpers ────────────────────────────────────────────────────────────────

const frame = (id: string, children: DesignNode[] = [], style: Record<string, unknown> = {}) =>
  ({ id, type: "frame", name: id, style, children }) as DesignNode;

const text = (id: string, value: string, style: Record<string, unknown> = {}) =>
  ({ id, type: "text", name: id, style, content: { text: value } }) as DesignNode;

const base = frame("root", [
  frame("hero", [text("h1", "Hello", { fontSize: 48, color: "#111" }), text("sub", "Sub")], {
    padding: 24,
    background: "#fff",
  }),
  frame("features", [text("f1", "One"), text("f2", "Two"), text("f3", "Three")]),
  frame("footer", [text("legal", "Legal")]),
]);

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function find(tree: DesignNode, id: string): DesignNode | null {
  if (tree.id === id) return tree;
  for (const child of tree.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function edit(tree: DesignNode, id: string, fn: (node: DesignNode) => void): DesignNode {
  const copy = clone(tree);
  const target = find(copy, id);
  assert.ok(target, `node "${id}" not found in tree`);
  fn(target);
  return copy;
}

function childIds(tree: DesignNode, id: string): string[] {
  const node = find(tree, id);
  assert.ok(node, `node "${id}" not found`);
  return (node.children ?? []).map((c) => c.id);
}

function countNodes(tree: DesignNode): number {
  return 1 + (tree.children ?? []).reduce((sum, c) => sum + countNodes(c), 0);
}

/** Merge wrapper that also asserts inputs are never mutated. */
function mergeChecked(b: DesignNode, l: DesignNode, r: DesignNode) {
  const before = [stableSerialize(b), stableSerialize(l), stableSerialize(r)];
  const result = mergeNodeTrees({ base: b, local: l, remote: r });
  const after = [stableSerialize(b), stableSerialize(l), stableSerialize(r)];
  assert.deepEqual(after, before, "mergeNodeTrees must not mutate its inputs");
  return result;
}

const cases: Array<[string, () => void]> = [];
function proofCase(name: string, fn: () => void) {
  cases.push([name, fn]);
}

// ─── Tree cases (1–23, including 16a–16c) ───────────────────────────────────

proofCase("1. different nodes", () => {
  const local = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Designer" };
  });
  const remote = edit(base, "f2", (n) => {
    (n.style as Record<string, unknown>).color = "red";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "h1")?.content?.text, "Designer");
  assert.equal((find(result.tree, "f2")?.style as Record<string, unknown>).color, "red");
  assert.equal(result.conflicts, 0);
  assert.ok(result.localKept > 0);
});

proofCase("2. same node, different properties", () => {
  const local = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).fontSize = 64;
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "#00f";
    n.content = { ...n.content, text: "Agent" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(find(result.tree, "h1")?.style, { fontSize: 64, color: "#00f" });
  assert.equal(find(result.tree, "h1")?.content?.text, "Agent");
  assert.equal(result.conflicts, 0);
});

proofCase("3. same property", () => {
  const local = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "green";
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal((find(result.tree, "h1")?.style as Record<string, unknown>).color, "blue");
  assert.equal(result.conflicts, 1);
});

proofCase("4. identical edits", () => {
  const local = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "blue";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(result.conflicts, 0);
  assert.equal(stableSerialize(result.tree), stableSerialize(local));
});

proofCase("5. no local change", () => {
  const local = clone(base);
  const remote = edit(base, "features", (n) => {
    n.children!.push(text("f4", "Four"));
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(stableSerialize(result.tree), stableSerialize(remote));
  assert.equal(result.conflicts, 0);
  assert.equal(result.localKept, 0);
});

proofCase("6. no remote change", () => {
  const local = edit(base, "features", (n) => {
    n.children!.splice(1, 0, text("mine", "Mine"));
  });
  const remote = clone(base);
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(stableSerialize(result.tree), stableSerialize(local));
});

proofCase("7. both add under one parent", () => {
  const local = edit(base, "features", (n) => {
    n.children!.splice(1, 0, text("mine", "Mine"));
  });
  const remote = edit(base, "features", (n) => {
    n.children!.push(text("f4", "Four"));
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f1", "mine", "f2", "f3", "f4"]);
  assert.equal(result.conflicts, 0);
});

proofCase("8. designer deletes, agent did not touch", () => {
  const local = edit(base, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const remote = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Updated" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "f2"), null);
  assert.equal(find(result.tree, "h1")?.content?.text, "Updated");
  assert.equal(result.conflicts, 0);
});

proofCase("9. designer deletes, agent edited", () => {
  const local = edit(base, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const remote = edit(base, "f2", (n) => {
    n.content = { ...n.content, text: "Agent Two" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "f2")?.content?.text, "Agent Two");
  assert.deepEqual(childIds(result.tree, "features"), ["f1", "f2", "f3"]);
  assert.equal(result.conflicts, 1);
});

proofCase("10. agent deletes", () => {
  const remote = edit(base, "features", (n) => {
    n.children = n.children!.filter((c) => c.id !== "f2");
  });
  const localElsewhere = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Designer" };
  });
  const r1 = mergeChecked(base, localElsewhere, remote);
  assert.ok(r1);
  assert.equal(find(r1.tree, "f2"), null);
  assert.equal(r1.conflicts, 0);

  const localOnDeleted = edit(base, "f2", (n) => {
    n.content = { ...n.content, text: "Designer Two" };
  });
  const r2 = mergeChecked(base, localOnDeleted, remote);
  assert.ok(r2);
  assert.equal(find(r2.tree, "f2"), null);
  assert.equal(r2.conflicts, 1);
});

proofCase("11. designer deletes a section, agent edits inside it", () => {
  const local = edit(base, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "hero");
  });
  const remote = edit(base, "sub", (n) => {
    n.content = { ...n.content, text: "Agent Sub" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "root"), ["hero", "features", "footer"]);
  assert.deepEqual(childIds(result.tree, "hero"), ["h1", "sub"]);
  assert.equal(find(result.tree, "sub")?.content?.text, "Agent Sub");
  assert.ok(result.conflicts >= 1);
});

proofCase("12. designer adds under a section the agent removed", () => {
  const local = edit(base, "hero", (n) => {
    n.children!.push(text("mine", "Mine"));
  });
  const remote = edit(base, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "hero");
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.equal(find(result.tree, "hero"), null);
  assert.equal(find(result.tree, "mine"), null);
  assert.ok(result.conflicts >= 1);
});

proofCase("13. designer moves, agent restyles", () => {
  const local = edit(base, "root", (rootNode) => {
    const hero = find(rootNode, "hero")!;
    const footer = find(rootNode, "footer")!;
    const subIdx = hero.children!.findIndex((c) => c.id === "sub");
    const [sub] = hero.children!.splice(subIdx, 1);
    footer.children!.unshift(sub!);
  });
  const remote = edit(base, "sub", (n) => {
    (n.style as Record<string, unknown>).color = "red";
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "hero"), ["h1"]);
  assert.deepEqual(childIds(result.tree, "footer"), ["sub", "legal"]);
  assert.equal((find(result.tree, "sub")?.style as Record<string, unknown>).color, "red");
  assert.equal(result.conflicts, 0);
});

proofCase("14. both move one node to different parents", () => {
  const local = edit(base, "root", (rootNode) => {
    const hero = find(rootNode, "hero")!;
    const footer = find(rootNode, "footer")!;
    const [sub] = hero.children!.splice(
      hero.children!.findIndex((c) => c.id === "sub"),
      1,
    );
    footer.children!.push(sub!);
  });
  const remote = edit(base, "root", (rootNode) => {
    const hero = find(rootNode, "hero")!;
    const features = find(rootNode, "features")!;
    const [sub] = hero.children!.splice(
      hero.children!.findIndex((c) => c.id === "sub"),
      1,
    );
    features.children!.push(sub!);
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  const featIds = childIds(result.tree, "features");
  assert.equal(featIds[featIds.length - 1], "sub");
  assert.deepEqual(childIds(result.tree, "footer"), ["legal"]);
  assert.ok(result.conflicts >= 1);
  assert.equal(countNodes(result.tree), countNodes(base));
});

proofCase("15. designer reorders, agent edits a child", () => {
  const local = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const remote = edit(base, "f1", (n) => {
    n.content = { ...n.content, text: "Agent One" };
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f3", "f2", "f1"]);
  assert.equal(find(result.tree, "f1")?.content?.text, "Agent One");
  assert.equal(result.conflicts, 0);
});

proofCase("16. both change one list", () => {
  const local = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const remote = edit(base, "features", (n) => {
    n.children!.push(text("f4", "Four"));
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f1", "f2", "f3", "f4"]);
  assert.equal(result.conflicts, 1);
});

proofCase("16a. a removal is not a reorder", () => {
  const local = edit(base, "root", (n) => {
    n.children = n.children!.filter((c) => c.id !== "features");
  });
  const remote = edit(base, "root", (n) => {
    n.children!.reverse();
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "root"), ["footer", "hero"]);
  assert.equal(result.conflicts, 0);
});

proofCase("16b. an addition is not a reorder", () => {
  const local = edit(base, "features", (n) => {
    n.children!.splice(1, 0, text("mine", "Mine"));
  });
  const remote = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  const ids = childIds(result.tree, "features");
  assert.ok(ids.includes("mine"));
  assert.deepEqual(
    ids.filter((id) => id !== "mine"),
    ["f3", "f2", "f1"],
  );
  assert.equal(result.conflicts, 0);
});

proofCase("16c. both reorder differently", () => {
  const local = edit(base, "features", (n) => {
    n.children!.reverse();
  });
  const remote = edit(base, "features", (n) => {
    const [first, second, ...rest] = n.children!;
    n.children = [second!, first!, ...rest];
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "features"), ["f2", "f1", "f3"]);
  assert.equal(result.conflicts, 1);
});

proofCase("17. a cycle returns null", () => {
  const local = edit(base, "root", (rootNode) => {
    const heroIdx = rootNode.children!.findIndex((c) => c.id === "hero");
    const [hero] = rootNode.children!.splice(heroIdx, 1);
    find(rootNode, "footer")!.children!.push(hero!);
  });
  const remote = edit(base, "root", (rootNode) => {
    const footerIdx = rootNode.children!.findIndex((c) => c.id === "footer");
    const [footer] = rootNode.children!.splice(footerIdx, 1);
    find(rootNode, "hero")!.children!.push(footer!);
  });
  assert.equal(mergeChecked(base, local, remote), null);
});

proofCase("18. duplicate ids and a different root return null", () => {
  const dupLocal = edit(base, "footer", (n) => {
    n.children!.push(text("f1", "Duplicate"));
  });
  assert.equal(mergeChecked(base, dupLocal, clone(base)), null);

  const diffRootRemote = edit(base, "root", (n) => {
    n.id = "other";
  });
  assert.equal(mergeChecked(base, clone(base), diffRootRemote), null);
});

proofCase("19. nested values (gradient, responsiveOverrides, hidden)", () => {
  const nestedBase = {
    id: "a",
    type: "frame",
    name: "a",
    style: { gradient: { type: "linear", stops: [1, 2] }, padding: 8 },
    responsiveOverrides: { mobile: { padding: 4 } },
    hidden: {},
    children: [],
  } as unknown as DesignNode;

  const local = edit(nestedBase, "a", (n) => {
    const node = n as unknown as Record<string, unknown>;
    (node.responsiveOverrides as Record<string, Record<string, unknown>>).mobile.fontSize = 12;
    (node.hidden as Record<string, unknown>).mobile = true;
    (node.style as Record<string, unknown>).gradient = { type: "radial", stops: [1, 2] };
  });
  const remote = edit(nestedBase, "a", (n) => {
    const node = n as unknown as Record<string, unknown>;
    (node.responsiveOverrides as Record<string, Record<string, unknown>>).mobile.padding = 2;
    (node.responsiveOverrides as Record<string, Record<string, unknown>>).desktop = { gap: 1 };
    (node.style as Record<string, unknown>).gradient = { type: "linear", stops: [3] };
  });

  const result = mergeChecked(nestedBase, local, remote);
  assert.ok(result);
  assert.deepEqual(result.tree.responsiveOverrides, {
    mobile: { padding: 2, fontSize: 12 },
    desktop: { gap: 1 },
  });
  assert.deepEqual(result.tree.hidden, { mobile: true });
  assert.deepEqual((result.tree.style as Record<string, unknown>).gradient, {
    type: "linear",
    stops: [3],
  });
  assert.equal(result.conflicts, 1);
});

proofCase("20. removing a style key", () => {
  const local = edit(base, "h1", (n) => {
    delete (n.style as Record<string, unknown>).color;
  });
  const remote = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).fontSize = 50;
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(find(result.tree, "h1")?.style, { fontSize: 50 });
  assert.equal(result.conflicts, 0);
});

proofCase("21. the shape of children survives", () => {
  const r1 = mergeChecked(base, clone(base), clone(base));
  assert.ok(r1);
  assert.equal("children" in find(r1.tree, "h1")!, false);

  const withEmptyFrame = frame("root", [frame("empty", [])]);
  const r2 = mergeChecked(withEmptyFrame, clone(withEmptyFrame), clone(withEmptyFrame));
  assert.ok(r2);
  assert.deepEqual(find(r2.tree, "empty")?.children, []);
});

proofCase("22. the agent replaces a section", () => {
  const local = edit(base, "h1", (n) => {
    n.content = { ...n.content, text: "Designer Hero" };
  });
  const remote = edit(base, "root", (n) => {
    n.children![0] = frame("hero2", [text("h1b", "New Hero")]);
  });
  const result = mergeChecked(base, local, remote);
  assert.ok(result);
  assert.deepEqual(childIds(result.tree, "root"), ["hero2", "features", "footer"]);
  assert.equal(find(result.tree, "h1"), null);
  assert.ok(result.conflicts >= 1);
});

proofCase("23. random merges (3,000 seeded rounds)", () => {
  // Deterministic Mulberry32 PRNG (never Math.random).
  let seed = 0x51a7b3c9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)]!;

  const STYLE_KEYS = ["color", "fontSize", "background", "padding", "opacity", "gap"];
  const STYLE_VALUES: Record<string, unknown[]> = {
    color: ["#111", "#222", "#f00", "#0a0", "#00f"],
    fontSize: [14, 16, 24, 32, 48, 64],
    background: ["#fff", "#000", "#eee", "#fafaf8"],
    padding: [0, 8, 16, 24, 32],
    opacity: [0.5, 0.8, 1],
    gap: [4, 8, 12, 16],
  };

  function collectAll(root: DesignNode): Array<{ node: DesignNode; parent: DesignNode | null }> {
    const out: Array<{ node: DesignNode; parent: DesignNode | null }> = [];
    const visit = (node: DesignNode, parent: DesignNode | null) => {
      out.push({ node, parent });
      for (const child of node.children ?? []) visit(child, node);
    };
    visit(root, null);
    return out;
  }

  function isDescendant(ancestor: DesignNode, targetId: string): boolean {
    if (ancestor.id === targetId) return true;
    return (ancestor.children ?? []).some((c) => isDescendant(c, targetId));
  }

  let addedCounter = 0;
  function mutate(tree: DesignNode, prefix: string): DesignNode {
    const copy = clone(tree);
    for (let step = 0; step < 4; step++) {
      const entries = collectAll(copy);
      const frames = entries.filter((e) => e.node.type === "frame").map((e) => e.node);
      const nonRoot = entries.filter((e) => e.parent !== null);
      const op = Math.floor(rand() * 5);

      if (op === 0) {
        // Set a style key
        const target = pick(entries).node;
        const key = pick(STYLE_KEYS);
        (target.style as Record<string, unknown>)[key] = pick(STYLE_VALUES[key]!);
      } else if (op === 1 && frames.length > 0) {
        // Add a text child to a frame
        const parent = pick(frames);
        const id = `${prefix}_${++addedCounter}`;
        parent.children = parent.children ?? [];
        const at = Math.floor(rand() * (parent.children.length + 1));
        parent.children.splice(at, 0, text(id, id));
      } else if (op === 2 && nonRoot.length > 0) {
        // Delete a non-root node
        const entry = pick(nonRoot);
        entry.parent!.children = (entry.parent!.children ?? []).filter((c) => c.id !== entry.node.id);
      } else if (op === 3 && frames.length > 0) {
        // Reverse a frame's children
        const target = pick(frames);
        if (target.children && target.children.length > 1) {
          target.children.reverse();
        }
      } else if (op === 4 && nonRoot.length > 0 && frames.length > 0) {
        // Move a non-root node under another frame that is not inside it
        const entry = pick(nonRoot);
        const validTargets = frames.filter(
          (f) => f.id !== entry.parent!.id && !isDescendant(entry.node, f.id),
        );
        if (validTargets.length > 0) {
          const dest = pick(validTargets);
          entry.parent!.children = (entry.parent!.children ?? []).filter((c) => c.id !== entry.node.id);
          dest.children = dest.children ?? [];
          const at = Math.floor(rand() * (dest.children.length + 1));
          dest.children.splice(at, 0, entry.node);
        }
      }
    }
    return copy;
  }

  const ROUNDS = 3000;
  const baseMap = flattenTree(base)!;
  let evaluated = 0;
  let nullCount = 0;

  for (let round = 0; round < ROUNDS; round++) {
    const local = mutate(base, `l${round}`);
    const remote = mutate(base, `r${round}`);
    const localMap = flattenTree(local);
    const remoteMap = flattenTree(remote);
    if (!localMap || !remoteMap) continue;
    evaluated += 1;

    const result = mergeNodeTrees({ base, local, remote });
    if (!result) {
      nullCount += 1;
      continue;
    }

    const resultMap = flattenTree(result.tree);
    assert.ok(resultMap, `round ${round}: merged tree had duplicate ids`);

    // Every node in the result exists in local or remote.
    for (const id of resultMap.nodes.keys()) {
      assert.ok(
        localMap.nodes.has(id) || remoteMap.nodes.has(id),
        `round ${round}: node ${id} missing from both local and remote`,
      );
    }

    // Every node the agent added (in remote, not in base) is in the result.
    for (const id of remoteMap.nodes.keys()) {
      if (!baseMap.nodes.has(id)) {
        assert.ok(resultMap.nodes.has(id), `round ${round}: agent-added node ${id} missing`);
      }
    }

    // For every node in both base and the result, every style key the agent changed has the agent's value.
    for (const [id, resNode] of resultMap.nodes) {
      const bNode = baseMap.nodes.get(id);
      if (!bNode) continue;
      const rNode = remoteMap.nodes.get(id);
      assert.ok(rNode, `round ${round}: base node ${id} in result must exist in remote`);
      const bStyle = (bNode.fields.style ?? {}) as Record<string, unknown>;
      const rStyle = (rNode.fields.style ?? {}) as Record<string, unknown>;
      const resStyle = (resNode.fields.style ?? {}) as Record<string, unknown>;
      for (const key of new Set([...Object.keys(bStyle), ...Object.keys(rStyle)])) {
        if (stableSerialize(rStyle[key]) !== stableSerialize(bStyle[key])) {
          assert.equal(
            stableSerialize(resStyle[key]),
            stableSerialize(rStyle[key]),
            `round ${round}: agent style ${id}.${key} was not preserved`,
          );
        }
      }
    }

    // Identity properties: only remote changed -> remote; only local changed -> local.
    const remoteOnly = mergeNodeTrees({ base, local: base, remote });
    assert.ok(remoteOnly);
    assert.equal(
      stableSerialize(remoteOnly.tree),
      stableSerialize(remote),
      `round ${round}: local=base merge must equal remote`,
    );
    const localOnly = mergeNodeTrees({ base, local, remote: base });
    assert.ok(localOnly);
    assert.equal(
      stableSerialize(localOnly.tree),
      stableSerialize(local),
      `round ${round}: remote=base merge must equal local`,
    );

    // When conflicts is 0, every node the designer added is in the result.
    if (result.conflicts === 0) {
      for (const id of localMap.nodes.keys()) {
        if (!baseMap.nodes.has(id)) {
          assert.ok(
            resultMap.nodes.has(id),
            `round ${round}: designer-added node ${id} lost despite 0 conflicts`,
          );
        }
      }
    }
  }

  assert.ok(evaluated > 0);
  assert.ok(
    nullCount / evaluated < 0.05,
    `expected < 5% null merges, got ${nullCount}/${evaluated}`,
  );
});

// ─── Item cases (24–31) ─────────────────────────────────────────────────────

function makeArtboard(
  id: string,
  pageTree: DesignNode | PageNode = clone(base),
  overrides: Partial<ArtboardItem> = {},
): ArtboardItem {
  return {
    id,
    kind: "artboard",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    zIndex: 1,
    locked: false,
    siteId: "site-1",
    breakpoint: "desktop",
    name: "Desktop",
    pageTree,
    compiledCode: "/* v1 */",
    ...overrides,
  };
}

function makeNote(id: string, overrides: Partial<NoteItem> = {}): NoteItem {
  return {
    id,
    kind: "note",
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    zIndex: 1,
    locked: false,
    text: "initial",
    color: "#FFFFFF",
    ...overrides,
  };
}

function makeFrameItem(id: string, overrides: Partial<FrameItem> = {}): FrameItem {
  return {
    id,
    kind: "frame",
    x: 10,
    y: 20,
    width: 240,
    height: 160,
    zIndex: 1,
    locked: false,
    name: "Card",
    style: { width: 240, height: 160, background: "#ffffff" },
    children: [text("card-title", "Title")],
    ...overrides,
  };
}

proofCase("24. one artboard, everything kept", () => {
  const b = makeArtboard("ab-1");
  const l = makeArtboard(
    "ab-1",
    edit(base, "h1", (n) => {
      n.content = { ...n.content, text: "Designer Headline" };
    }),
    { x: 120 },
  );
  const r = makeArtboard(
    "ab-1",
    edit(base, "f2", (n) => {
      (n.style as Record<string, unknown>).color = "#00f";
    }),
    { name: "Landing Desktop" },
  );

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.localChangesKept, 1);
  const merged = result.items[0] as ArtboardItem;
  assert.equal(merged.x, 120);
  assert.equal(merged.name, "Landing Desktop");
  const mergedTree = merged.pageTree as DesignNode;
  assert.equal(find(mergedTree, "h1")?.content?.text, "Designer Headline");
  assert.equal((find(mergedTree, "f2")?.style as Record<string, unknown>).color, "#00f");
});

proofCase("25. same property inside an artboard", () => {
  const b = makeArtboard("ab-1");
  const localTree = edit(
    edit(base, "h1", (n) => {
      (n.style as Record<string, unknown>).color = "green";
    }),
    "sub",
    (n) => {
      n.content = { ...n.content, text: "Designer Sub" };
    },
  );
  const remoteTree = edit(base, "h1", (n) => {
    (n.style as Record<string, unknown>).color = "purple";
  });
  const l = makeArtboard("ab-1", localTree);
  const r = makeArtboard("ab-1", remoteTree);

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  const merged = result.items[0] as ArtboardItem;
  const mergedTree = merged.pageTree as DesignNode;
  assert.equal((find(mergedTree, "h1")?.style as Record<string, unknown>).color, "purple");
  assert.equal(find(mergedTree, "sub")?.content?.text, "Designer Sub");
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "both-edited");
  assert.equal(result.conflicts[0]!.propertyConflicts, 1);
  assert.equal(stableSerialize(result.conflicts[0]!.localItem), stableSerialize(l));
});

proofCase("26. a canvas frame", () => {
  const b = makeFrameItem("fr-1");
  const l: FrameItem = {
    ...clone(b),
    x: 50,
    width: 300,
    style: { ...b.style, width: 300 },
  };
  const r: FrameItem = {
    ...clone(b),
    style: { ...b.style, background: "#111111" },
    children: [text("card-title", "Agent Title")],
  };

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  const merged = result.items[0] as FrameItem;
  assert.equal(merged.x, 50);
  assert.equal(merged.width, 300);
  assert.equal(merged.style.width, 300);
  assert.equal(merged.style.background, "#111111");
  assert.equal(merged.children[0]?.content?.text, "Agent Title");
});

proofCase("27. an item without a tree", () => {
  const b = makeNote("n1");
  const l = makeNote("n1", { x: 80 });
  const r = makeNote("n1", { text: "agent text" });

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  const merged = result.items[0] as NoteItem;
  assert.equal(merged.x, 80);
  assert.equal(merged.text, "agent text");
});

proofCase("28. fallback on legacy pageTree", () => {
  const legacyBase = { id: "p-root", type: "page", children: [] } as unknown as PageNode;
  const legacyLocal = { id: "p-root", type: "page", children: [{ id: "s1", type: "hero" }] } as unknown as PageNode;
  const legacyRemote = { id: "p-root", type: "page", children: [{ id: "s2", type: "footer" }] } as unknown as PageNode;

  const b = makeArtboard("ab-legacy", legacyBase);
  const l = makeArtboard("ab-legacy", legacyLocal);
  const r = makeArtboard("ab-legacy", legacyRemote);

  assert.equal(mergeItemContents(b, l, r), null);

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.equal(stableSerialize(result.items[0]), stableSerialize(r));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0]!.kind, "both-edited");
  assert.equal(result.conflicts[0]!.propertyConflicts, undefined);
});

proofCase("29. compiledCode takes the agent's version", () => {
  const b = makeArtboard("ab-1", clone(base), { compiledCode: "/* base */" });
  const l = makeArtboard(
    "ab-1",
    edit(base, "h1", (n) => {
      n.content = { ...n.content, text: "Designer" };
    }),
    { compiledCode: "/* local */" },
  );
  const r = makeArtboard(
    "ab-1",
    edit(base, "f2", (n) => {
      (n.style as Record<string, unknown>).color = "red";
    }),
    { compiledCode: "/* agent compiled */" },
  );

  const result = mergeCanvasItems({ base: [b], local: [l], remote: [r] });
  assert.deepEqual(result.conflicts, []);
  assert.equal((result.items[0] as ArtboardItem).compiledCode, "/* agent compiled */");
});

proofCase('30. whenRemoteDeletedLocalEdited: default vs "drop"', () => {
  const a = makeNote("a");
  const b = makeNote("b");
  const c = makeNote("c");
  const aEdited = makeNote("a", { x: 42 });

  const baseItems: CanvasItem[] = [a, b, c];
  const localItems: CanvasItem[] = [aEdited, b, c];
  const remoteItems: CanvasItem[] = [b, c];

  const defaultResult = mergeCanvasItems({ base: baseItems, local: localItems, remote: remoteItems });
  assert.ok(defaultResult.items.some((item) => item.id === "a"));
  assert.equal(defaultResult.conflicts.length, 1);
  assert.equal(defaultResult.conflicts[0]!.kind, "remote-deleted-local-edited");

  const dropResult = mergeCanvasItems({
    base: baseItems,
    local: localItems,
    remote: remoteItems,
    whenRemoteDeletedLocalEdited: "drop",
  });
  assert.equal(
    dropResult.items.some((item) => item.id === "a"),
    false,
  );
});

proofCase("31. describeMergeConflicts toast sentences", () => {
  assert.equal(describeMergeConflicts([]), "");

  const oneProp: CanvasMergeConflict[] = [
    { itemId: "ab-1", kind: "both-edited", localItem: makeNote("ab-1"), propertyConflicts: 1 },
  ];
  assert.ok(describeMergeConflicts(oneProp).includes("1 of your changes was replaced"));

  const multiProp: CanvasMergeConflict[] = [
    { itemId: "ab-1", kind: "both-edited", localItem: makeNote("ab-1"), propertyConflicts: 2 },
    { itemId: "ab-2", kind: "both-edited", localItem: makeNote("ab-2"), propertyConflicts: 1 },
  ];
  assert.ok(describeMergeConflicts(multiProp).includes("3 of your changes were replaced"));

  const fallback: CanvasMergeConflict[] = [
    { itemId: "ab-1", kind: "both-edited", localItem: makeNote("ab-1") },
  ];
  assert.ok(
    describeMergeConflicts(fallback).includes(
      "1 item you were editing was also changed by the agent",
    ),
  );
});

function main() {
  let passed = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      passed += 1;
      console.log(`  ok  ${name}`);
    } catch (error) {
      console.error(`  FAIL ${name}`);
      throw error;
    }
  }
  console.log(`proof:node-merge passed (${passed}/${cases.length})`);
  console.log("[proof:node-merge] ok");
}

main();
