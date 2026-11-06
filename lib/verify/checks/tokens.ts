import { colorDistance, parseColor, toHex } from "../color";
import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

const COLOR_PROPS = ["foreground", "background", "borderColor"] as const;
/** Within this distance a color counts as the token (rounding, alpha flattening). */
const TOKEN_MATCH_DELTA_E = 3;
/** Within this distance a stray color is drift and snaps to the token; beyond it, it is a choice to review. */
const SNAP_DELTA_E = 15;

function isNeutralExtreme(hex: string): boolean {
  return hex === "#FFFFFF" || hex === "#000000";
}

export const tokensCheck: DesignCheck = {
  id: "tokens",
  needs: "tree",
  unavailable: ({ tokens }) => (tokens?.colors ? null : "no project token set"),
  run({ tree, tokens }) {
    const palette = Object.entries(tokens?.colors ?? {}).flatMap(([name, value]) => {
      const parsed = parseColor(value);
      return parsed ? [{ name, value: toHex(parsed), color: parsed }] : [];
    });
    if (palette.length === 0) return [];
    const index = indexTree(tree);
    const issues: ScanIssue[] = [];
    for (const { node } of index.inOrder) {
      if (index.statusIds.has(node.id)) continue;
      for (const prop of COLOR_PROPS) {
        const parsed = parseColor(node.style[prop]);
        if (!parsed || parsed.a < 1) continue;
        const hex = toHex(parsed);
        if (isNeutralExtreme(hex)) continue;
        const nearest = palette
          .map((token) => ({ ...token, distance: colorDistance(parsed, token.color) }))
          .sort((a, b) => a.distance - b.distance)[0]!;
        if (nearest.distance <= TOKEN_MATCH_DELTA_E) continue;
        issues.push({
          id: `tokens:${node.id}:${prop}`,
          check: "tokens",
          severity: "warning",
          nodeId: node.id,
          message: `${prop === "foreground" ? "Text" : prop === "background" ? "Fill" : "Border"} color ${hex} is not a project token (closest: ${nearest.name} ${nearest.value}).`,
          measured: { color: hex, token: nearest.name, tokenValue: nearest.value, deltaE: Number(nearest.distance.toFixed(1)) },
          ...(nearest.distance <= SNAP_DELTA_E
            ? { fix: { label: `Use ${nearest.name} ${nearest.value}`, patches: [{ nodeId: node.id, style: { [prop]: nearest.value } }] } }
            : {}),
        });
      }
    }
    return issues;
  },
};
