import type { CloudFrame, CloudOption, CloudTarget } from "@/lib/cloud/types";

type Box = Pick<CloudTarget, "x" | "y" | "width" | "height">;
type Hint = { filter: string; box?: Box } | { bounds: Box };

// A hint never changes a capture, edits code or supplies input to the runner.
// Match one explicit literal binding only. Never pass source CSS to the DOM,
// execute a selector, or infer the meaning of shader variables from labels.
export function instantHint(frame: CloudFrame, option: CloudOption, id: string, value: number): Hint | undefined {
  const control = option.controls.find(c => c.id === id);
  if (!control || !Number.isFinite(value) || value < control.min || value > control.max) return;
  const token = "{{" + id + "}}";
  const edits = option.edits.filter(edit => edit.replace.includes(token));
  if (edits.length !== 1) return;
  const parts = edits[0].replace.split(token);
  if (parts.length !== 2) return;
  const [before, after] = parts;
  const context = before.slice(-1024);
  const css = /(?:^|[;}])\s*(html|body|:root|#[\w-]+)\s*\{[^{}]*$/.exec(context);
  const tag = context.slice(context.lastIndexOf("<"));
  const inline = /^<[a-zA-Z][\w-]*\s[^<>]*$/.test(tag) && /\sstyle\s*=\s*(?:\{\{|["'])/.test(tag)
    ? /\sid=["']([\w-]+)["']/.exec(tag) : null;
  const selector = css?.[1] ?? (inline && "#" + inline[1]);
  if (!selector) return;
  const target = frame.targets.find(t => t.selector === selector);
  if (selector.startsWith("#") && !target) return;

  // Filter differences can be previewed over the extant pixels. Do not try to
  // invert a zero factor, unblur an image, or apply a filter chain twice.
  const filter = /(?:^|[;{"'])\s*filter\s*:\s*["']?(hue-rotate|brightness|contrast|saturate)\(\s*$/.exec(context);
  const end = /^\s*(deg|%)?\)\s*(?:[;"'}]|$)/.exec(after);
  if (filter && end) {
    if (filter[1] === "hue-rotate" && end[1] === "deg") {
      return { box: target, filter: `hue-rotate(${(value - control.value) % 360}deg)` };
    }
    const ratio = value / control.value;
    if (filter[1] !== "hue-rotate" && end[1] !== "deg" && control.value > 0 && ratio >= 0 && ratio <= 8) {
      return { box: target, filter: `${filter[1]}(${ratio})` };
    }
  }

  // Show geometry as a guide, keeping the captured layout intact until the
  // private browser computes actual wrapping, constraints and sibling reflow.
  const dimension = /[;{,"]\s*(width|height|font-size|fontSize)\s*:\s*["']?$/.exec(context)?.[1];
  if (!target || !dimension || control.unit !== "px" || control.value <= 0 || value <= 0) return;
  if (!/^px\s*(?:[;}"']|$)/.test(after) && !(inline && /^\s*[,}]/.test(after))) return;
  const ratio = value / control.value;
  if (!Number.isFinite(ratio) || ratio > 8) return;
  return { bounds: {
    x: target.x, y: target.y,
    width: target.width * (dimension === "height" ? 1 : ratio),
    height: target.height * (dimension === "width" ? 1 : ratio),
  } };
}
