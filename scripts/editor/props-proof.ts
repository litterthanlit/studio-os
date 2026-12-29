/** Which components a file has and which values each one asks for, read without running it. */
import assert from "node:assert/strict";
import { componentsIn } from "../../lib/editor/source/exports";
import { propsOf } from "../../lib/editor/source/props";
import { hostedRequest } from "../../lib/editor/cloud/session";

assert.deepEqual(componentsIn("function Card() {}\nconst helper = 1;\nexport { Card };"), ["Card"]);
assert.deepEqual(componentsIn("const Card = () => null, x = 1;\nexport {\n  Card as Panel,\n  Card as default,\n};"), ["default", "Panel"]);
assert.deepEqual(componentsIn("export let Card = memo(Inner);\nexport const FAQ = () => null;\nexport const API_URL = '';"), ["Card", "FAQ"]);
assert.deepEqual(componentsIn("export { Card } from './Card';\nexport { Missing };\nexport type { Props };"), []);

const brief = (code: string, name: string, file = "Card.tsx") => propsOf(code, file, name).map(({ name, kind, required, choices }) => [name, kind, required, ...(choices ? [choices] : [])]);
assert.deepEqual(brief("export function ConfidenceBadge({ confidence }: { confidence: number }) { return null }", "ConfidenceBadge"), [["confidence", "number", true]]);
assert.deepEqual(brief(`
  type Tone = "calm" | "loud";
  interface Base { title: string; children?: React.ReactNode }
  interface Props extends Base { tone?: Tone; open: boolean; rows: { id: number }[]; onClose(): void; onPick: (id: number) => void; width: number }
  const Card = memo(forwardRef<HTMLDivElement, Props>(({ title, width = 3, ...rest }: Props, ref) => null));
  export { Card as default };
`, "default"), [["title", "text", true], ["open", "switch", true], ["rows", "other", true], ["children", "text", false], ["tone", "choice", false, ["calm", "loud"]], ["width", "number", false]]);
assert.deepEqual(brief("export const Card: React.FC<{ size: 1 | 2 }> = (props) => null", "Card"), [["size", "choice", true, [1, 2]]]);
assert.deepEqual(brief("import type { Props } from './types'; export function Card({ total, big = false, onOpen }: Props) { return null }", "Card"), [["total", "other", false], ["big", "switch", false]]);
assert.deepEqual(brief("export default ({ label = 'Go', count }) => null", "default", "Card.jsx"), [["label", "text", false], ["count", "other", false]]);
assert.deepEqual(brief("export function Card( {", "Card"), []);

const build = (props: unknown) => hostedRequest.safeParse({ action: "build", projectId: "p", entry: { file: "src/Card.tsx", name: "Card" }, pin: "a".repeat(64), props }).success;
assert.ok(build({ confidence: 0.85, "aria-label": "Sure", rows: [{ id: 1 }], none: null }));
for (const bad of [{ "a b": 1 }, { "x\"}": 1 }, { big: "x".repeat(20_001) }, "code"]) assert.ok(!build(bad), JSON.stringify(bad).slice(0, 40));
const sly = hostedRequest.parse({ action: "build", projectId: "p", entry: { file: "src/Card.tsx", name: "Card" }, pin: "a".repeat(64), props: JSON.parse('{"__proto__":{"x":1},"ok":1}') });
assert.equal(JSON.stringify("props" in sly && sly.props), '{"ok":1}');

console.log("PASS component exports, the values they ask for, and what is accepted as a value");
