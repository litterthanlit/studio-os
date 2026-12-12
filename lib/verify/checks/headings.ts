import { fontSizeOf, indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

/** Text at or above this size reads as a heading. */
export const HEADING_MIN_PX = 24;

export const headingsCheck: DesignCheck = {
  id: "headings",
  needs: "tree",
  run({ tree }) {
    const index = indexTree(tree);
    const headings = index.inOrder.filter(({ node }) => node.type === "text" && node.content?.text && fontSizeOf(node) >= HEADING_MIN_PX && !index.statusIds.has(node.id));
    if (headings.length === 0) return [];
    const largest = Math.max(...headings.map(({ node }) => fontSizeOf(node)));
    const tops = headings.filter(({ node }) => fontSizeOf(node) === largest);
    const issues: ScanIssue[] = [];
    for (const extra of tops.slice(1)) {
      issues.push({
        id: `headings:${extra.node.id}:second-top`,
        check: "headings",
        severity: "warning",
        nodeId: extra.node.id,
        message: `A second top-level heading (${largest}px) competes with “${tops[0]!.node.content?.text?.slice(0, 40)}”.`,
        measured: { fontSize: largest, topLevelHeadings: tops.length },
      });
    }
    const first = headings[0]!;
    if (fontSizeOf(first.node) < largest) {
      issues.push({
        id: `headings:${first.node.id}:before-main`,
        check: "headings",
        severity: "warning",
        nodeId: first.node.id,
        message: `A ${fontSizeOf(first.node)}px heading comes before the ${largest}px main heading.`,
        measured: { fontSize: fontSizeOf(first.node), mainFontSize: largest },
      });
    }
    return issues;
  },
};
