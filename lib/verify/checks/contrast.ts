import { parseColor, contrastRatio, colorDistance, nudgeLightnessForContrast, toHex, type RGBA } from "../color";
import { effectiveBackground, effectiveForeground, fontSizeOf, indexTree, isTextBearing } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

/** WCAG 2.2 AA: 3:1 for large text (≥ 24px, or ≥ 18.66px at 700+), 4.5:1 otherwise. */
export function requiredContrast(fontSize: number, fontWeight: number): number {
  return fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700) ? 3 : 4.5;
}

/** Palette colors (tree + tokens) close to `color` that pass on `background`, nearest first. */
function paletteCandidate(color: RGBA, background: RGBA, minRatio: number, palette: RGBA[]): RGBA | null {
  return (
    palette
      .filter((candidate) => candidate.a >= 1 && contrastRatio(candidate, background) >= minRatio && colorDistance(candidate, color) <= 25)
      .sort((a, b) => colorDistance(a, color) - colorDistance(b, color))[0] ?? null
  );
}

export const contrastCheck: DesignCheck = {
  id: "contrast",
  needs: "tree",
  run({ tree, render, tokens }) {
    const index = indexTree(tree);
    const palette = [
      ...index.inOrder.flatMap(({ node }) => [node.style.foreground, node.style.background]),
      ...Object.values(tokens?.colors ?? {}),
    ].flatMap((value) => {
      const parsed = parseColor(value);
      return parsed ? [parsed] : [];
    });
    const issues: ScanIssue[] = [];
    for (const entry of index.inOrder) {
      const { node } = entry;
      if (!isTextBearing(node)) continue;
      const measured = render?.nodes[node.id];
      if (measured?.overImage) continue;
      const foreground = measured ? parseColor(measured.color) : effectiveForeground(entry);
      const background = measured ? parseColor(measured.backgroundColor) : effectiveBackground(entry);
      if (!foreground || !background) continue;
      const fontSize = measured?.fontSize ?? fontSizeOf(node);
      const fontWeight = measured?.fontWeight ?? node.style.fontWeight ?? (node.type === "button" ? 500 : 400);
      const required = requiredContrast(fontSize, fontWeight);
      const ratio = contrastRatio(foreground, background);
      if (ratio >= required) continue;
      const fixed = paletteCandidate(foreground, background, required, palette) ?? nudgeLightnessForContrast(foreground, background, required);
      issues.push({
        id: `contrast:${node.id}`,
        check: "contrast",
        severity: "error",
        nodeId: node.id,
        message: `Text contrast is ${ratio.toFixed(2)}:1 on ${toHex(background)}; WCAG AA needs ${required}:1.`,
        measured: { ratio: Number(ratio.toFixed(2)), required, foreground: toHex(foreground), background: toHex(background) },
        ...(fixed ? { fix: { label: `Set text to ${toHex(fixed)}`, patches: [{ nodeId: node.id, style: { foreground: toHex(fixed) } }] } } : {}),
      });
    }
    return issues;
  },
};
