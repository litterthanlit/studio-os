export const MAX_TREE_DEPTH = 64;

type StackEntry = {
  current: object;
  treeDepth: number;
  innerDepth: number;
};

/**
 * Iterative (stack-safe, non-recursive) nesting depth check for caller-supplied
 * DesignNode trees. Run BEFORE `JSON.stringify`, `structuredClone`, or recursive
 * validators so deeply nested inputs return a clean 400 instead of overflowing
 * the V8 call stack.
 *
 * Counts `children` node chains up to `maxDepth` (default 64 levels, root = 1)
 * while independently bounding nested non-`children` objects/arrays at `maxDepth`.
 */
export function exceedsMaxTreeDepth(node: unknown, maxDepth = MAX_TREE_DEPTH): boolean {
  if (!node || typeof node !== "object") return false;
  if (maxDepth < 1) return true;

  const maxVisitedScore = new Map<object, number>();
  const stack: StackEntry[] = [{ current: node, treeDepth: 1, innerDepth: 0 }];

  while (stack.length > 0) {
    const { current, treeDepth, innerDepth } = stack.pop()!;
    if (treeDepth > maxDepth || innerDepth > maxDepth) {
      return true;
    }

    const score = Math.max(treeDepth, innerDepth);
    const prev = maxVisitedScore.get(current);
    if (prev !== undefined && prev >= score) {
      continue;
    }
    maxVisitedScore.set(current, score);

    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i++) {
        const item = current[i];
        if (item && typeof item === "object") {
          stack.push({ current: item, treeDepth, innerDepth: innerDepth + 1 });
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
            stack.push({ current: child, treeDepth: treeDepth + 1, innerDepth: innerDepth + 1 });
          } else {
            stack.push({ current: child, treeDepth: treeDepth + 1, innerDepth: 0 });
          }
        }
      } else {
        stack.push({ current: value, treeDepth, innerDepth: innerDepth + 1 });
      }
    }
  }

  return false;
}
