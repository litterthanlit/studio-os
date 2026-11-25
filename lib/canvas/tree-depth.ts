export const MAX_TREE_DEPTH = 64;

type StackFrame =
  | {
      kind: "enter";
      current: object;
      treeDepth: number;
      innerDepth: number;
    }
  | {
      kind: "exit";
      current: object;
    };

type VisitedDepth = {
  treeDepth: number;
  innerDepth: number;
};

/**
 * Iterative (stack-safe, non-recursive) nesting depth check for caller-supplied
 * DesignNode trees. Run BEFORE `JSON.stringify`, `structuredClone`, or recursive
 * validators so deeply nested or cyclic inputs return a clean 400 instead of
 * overflowing the V8 call stack or throwing a circular-reference TypeError.
 *
 * Counts `children` node chains up to `maxDepth` (default 64 levels, root = 1)
 * while independently bounding nested non-`children` objects/arrays at `maxDepth`.
 */
export function exceedsMaxTreeDepth(node: unknown, maxDepth = MAX_TREE_DEPTH): boolean {
  if (!node || typeof node !== "object") return false;
  if (maxDepth < 1) return true;

  const active = new Set<object>();
  const maxVisited = new Map<object, VisitedDepth>();
  const stack: StackFrame[] = [{ kind: "enter", current: node, treeDepth: 1, innerDepth: 0 }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === "exit") {
      active.delete(frame.current);
      continue;
    }

    const { current, treeDepth, innerDepth } = frame;
    if (active.has(current)) {
      return true;
    }
    if (treeDepth > maxDepth || innerDepth > maxDepth) {
      return true;
    }

    const prev = maxVisited.get(current);
    if (prev !== undefined && prev.treeDepth >= treeDepth && prev.innerDepth >= innerDepth) {
      continue;
    }
    maxVisited.set(current, {
      treeDepth: prev ? Math.max(prev.treeDepth, treeDepth) : treeDepth,
      innerDepth: prev ? Math.max(prev.innerDepth, innerDepth) : innerDepth,
    });

    active.add(current);
    stack.push({ kind: "exit", current });

    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i++) {
        const item = current[i];
        if (item && typeof item === "object") {
          stack.push({ kind: "enter", current: item, treeDepth, innerDepth: innerDepth + 1 });
        }
      }
      continue;
    }

    const record = current as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const value = record[key];
      if (!value || typeof value !== "object") continue;

      if (key === "children" && Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const child = value[i];
          if (!child || typeof child !== "object") continue;
          if (Array.isArray(child)) {
            stack.push({ kind: "enter", current: child, treeDepth: treeDepth + 1, innerDepth: 1 });
          } else {
            stack.push({ kind: "enter", current: child, treeDepth: treeDepth + 1, innerDepth: 0 });
          }
        }
      } else {
        stack.push({ kind: "enter", current: value, treeDepth, innerDepth: innerDepth + 1 });
      }
    }
  }

  return false;
}
