import { indexTree } from "../tree";
import type { DesignCheck, ScanIssue } from "../types";

const GENERIC_NAME = /^(image|img|photo|picture|media|hero image)[\s\-_\d]*$/i;

export const altCheck: DesignCheck = {
  id: "alt",
  needs: "tree",
  run({ tree }) {
    const issues: ScanIssue[] = [];
    for (const { node } of indexTree(tree).inOrder) {
      if (node.type !== "image" || node.content?.alt?.trim()) continue;
      const name = node.name?.trim() ?? "";
      const describable = name.length > 2 && !GENERIC_NAME.test(name);
      issues.push({
        id: `alt:${node.id}`,
        check: "alt",
        severity: "error",
        nodeId: node.id,
        message: "Image has no alt text.",
        ...(describable ? { fix: { label: `Use “${name}” as alt text`, patches: [{ nodeId: node.id, content: { alt: name } }] } } : {}),
      });
    }
    return issues;
  },
};
