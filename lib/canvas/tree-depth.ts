export const MAX_TREE_DEPTH = 64;

type FrameMode = "node" | "childrenArray" | "inner";

type StackFrame =
  | {
      kind: "enter";
      current: object;
      mode: FrameMode;
      treeDepth: number;
      innerDepth: number;
      rawDepth: number;
    }
  | {
      kind: "exit";
      current: object;
    };

type ModeVisitedDepth = {
  treeDepth: number;
  innerDepth: number;
  rawDepth: number;
};

type VisitedRecord = {
  node?: ModeVisitedDepth;
  childrenArray?: ModeVisitedDepth;
  inner?: ModeVisitedDepth;
};

/**
 * Iterative (stack-safe, non-recursive) nesting depth check for caller-supplied
 * DesignNode trees. Run BEFORE `JSON.stringify`, `structuredClone`, or recursive
 * validators so deeply nested or cyclic inputs return a clean 400 instead of
 * overflowing the V8 call stack or throwing a circular-reference TypeError.
 *
 * Counts `children` node chains up to `maxDepth` (default 64 levels, root = 1)
 * only at `DesignNode` boundaries (`innerDepth === 0`), bounds nested non-`children`
 * objects/arrays at `maxDepth`, and enforces a hard cumulative JS nesting cap of
 * `maxDepth * 2 + 16` (`144` hops at default `maxDepth = 64`).
 */
export function exceedsMaxTreeDepth(node: unknown, maxDepth = MAX_TREE_DEPTH): boolean {
  if (!node || typeof node !== "object") return false;
  if (maxDepth < 1) return true;

  const maxRawDepth = maxDepth * 2 + 16;
  const active = new Set<object>();
  const maxVisited = new Map<object, VisitedRecord>();
  const rootMode: FrameMode = Array.isArray(node) ? "inner" : "node";
  const stack: StackFrame[] = [
    { kind: "enter", current: node, mode: rootMode, treeDepth: 1, innerDepth: 0, rawDepth: 0 },
  ];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "exit") {
      active.delete(frame.current);
      continue;
    }

    const { current, mode, treeDepth, innerDepth, rawDepth } = frame;
    if (active.has(current)) {
      return true;
    }
    if (treeDepth > maxDepth || innerDepth > maxDepth || rawDepth > maxRawDepth) {
      return true;
    }

    let visited = maxVisited.get(current);
    const prev = visited?.[mode];
    if (
      prev !== undefined &&
      prev.treeDepth >= treeDepth &&
      prev.innerDepth >= innerDepth &&
      prev.rawDepth >= rawDepth
    ) {
      continue;
    }
    if (!visited) {
      visited = {};
      maxVisited.set(current, visited);
    }
    visited[mode] = {
      treeDepth: prev ? Math.max(prev.treeDepth, treeDepth) : treeDepth,
      innerDepth: prev ? Math.max(prev.innerDepth, innerDepth) : innerDepth,
      rawDepth: prev ? Math.max(prev.rawDepth, rawDepth) : rawDepth,
    };

    active.add(current);
    stack.push({ kind: "exit", current });

    if (Array.isArray(current)) {
      const arrRecord = current as unknown as Record<string, unknown>;
      for (const key of Object.keys(current)) {
        const item = arrRecord[key];
        if (!item || typeof item !== "object") continue;

        if (mode === "childrenArray") {
          const idx = Number(key);
          const isArrayIndex =
            Number.isInteger(idx) && idx >= 0 && idx < current.length && String(idx) === key;
          if (isArrayIndex) {
            if (Array.isArray(item)) {
              stack.push({
                kind: "enter",
                current: item,
                mode: "inner",
                treeDepth: treeDepth + 1,
                innerDepth: 1,
                rawDepth: rawDepth + 1,
              });
            } else {
              stack.push({
                kind: "enter",
                current: item,
                mode: "node",
                treeDepth: treeDepth + 1,
                innerDepth: 0,
                rawDepth: rawDepth + 1,
              });
            }
          } else {
            stack.push({
              kind: "enter",
              current: item,
              mode: "inner",
              treeDepth,
              innerDepth: innerDepth + 1,
              rawDepth: rawDepth + 1,
            });
          }
        } else {
          stack.push({
            kind: "enter",
            current: item,
            mode: "inner",
            treeDepth,
            innerDepth: innerDepth + 1,
            rawDepth: rawDepth + 1,
          });
        }
      }
      continue;
    }

    const record = current as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (!value || typeof value !== "object") continue;

      if (mode === "node" && innerDepth === 0 && key === "children" && Array.isArray(value)) {
        stack.push({
          kind: "enter",
          current: value,
          mode: "childrenArray",
          treeDepth,
          innerDepth: 0,
          rawDepth: rawDepth + 1,
        });
      } else {
        stack.push({
          kind: "enter",
          current: value,
          mode: "inner",
          treeDepth,
          innerDepth: innerDepth + 1,
          rawDepth: rawDepth + 1,
        });
      }
    }
  }

  return false;
}
