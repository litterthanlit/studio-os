import type { DesignNode, DesignNodeStyle } from "@/lib/canvas/design-node";
import { parseColor, toHex } from "../color";
import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

const COMPARED = ["borderRadius", "fontSize", "fontWeight"] as const;

/** Buttons with the same fill are instances of one component: radius, size and weight should match. */
function groupKey(node: DesignNode): string {
  const fill = parseColor(node.style.background);
  return fill && fill.a > 0 ? toHex(fill) : "outline";
}

function majority<T>(values: T[]): T | undefined {
  const counts = new Map<string, { value: T; count: number }>();
  for (const value of values) {
    const key = JSON.stringify(value);
    counts.set(key, { value, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  const sorted = [...counts.values()].sort((a, b) => b.count - a.count);
  return sorted.length > 1 && sorted[0]!.count === sorted[1]!.count ? undefined : sorted[0]?.value;
}

export const consistencyCheck: DesignCheck = {
  id: "consistency",
  needs: "tree",
  run({ tree }) {
    const groups = new Map<string, DesignNode[]>();
    for (const { node } of indexTree(tree).inOrder) {
      if (node.type !== "button") continue;
      groups.set(groupKey(node), [...(groups.get(groupKey(node)) ?? []), node]);
    }
    const issues: ScanIssue[] = [];
    for (const [key, buttons] of groups) {
      if (buttons.length < 3) continue;
      const expected = Object.fromEntries(COMPARED.map((prop) => [prop, majority(buttons.map((button) => button.style[prop]))])) as Partial<DesignNodeStyle>;
      for (const button of buttons) {
        const differs = COMPARED.filter((prop) => expected[prop] !== undefined && button.style[prop] !== expected[prop]);
        if (differs.length === 0) continue;
        issues.push({
          id: `consistency:${button.id}`,
          check: "consistency",
          severity: "warning",
          nodeId: button.id,
          message: `Differs from the other ${key === "outline" ? "outline" : key} buttons in ${differs.join(", ")}.`,
          measured: Object.fromEntries(differs.map((prop) => [prop, `${button.style[prop] ?? "unset"} → ${expected[prop]}`])),
          fix: {
            label: "Match the other buttons",
            patches: [{ nodeId: button.id, style: Object.fromEntries(differs.map((prop) => [prop, expected[prop]])) }],
          },
        });
      }
    }
    return issues;
  },
};
