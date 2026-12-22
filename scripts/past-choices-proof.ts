/** What Studio remembers about a choice, and what an agent that was not there is told. Runs offline. */
import assert from "node:assert/strict";
import type { AgentDirection, BrainstormOption, BrainstormOptionRef, DirectionMessage } from "../lib/canvas/unified-canvas-state";
import { choiceFrom, choicesAsText, pastChoices, type ApprovedChoice } from "../lib/verify/choice";

const option = (id: string, title: string, summary = `${title} summary`): BrainstormOption => ({ id, label: id, title, summary });
const round = (id: string, options: BrainstormOption[], basedOn?: BrainstormOptionRef): DirectionMessage => ({
  id, role: "agent", text: "Choose one", options, createdAt: "2026-12-14T09:00:00.000Z", ...(basedOn ? { basedOn } : {}),
});
const thread = (messages: DirectionMessage[], extra: Partial<AgentDirection> = {}): AgentDirection => ({
  id: "orders", prompt: "Make the orders screen easier to scan", kind: "brainstorm", status: "picked", targetName: " Orders ",
  createdAt: "2026-12-14T09:00:00.000Z", updatedAt: "2026-12-14T09:00:00.000Z", messages, ...extra,
});
const titles = (ideas?: Array<{ title: string }>) => ideas?.map(({ title }) => title);

const first = round("r1", [option("A", "Cards"), option("B", "Dense table"), option("C", "Split view")]);
const orders = thread([first]);
const pick = { optionMessageId: "r1", optionId: "B" };
const choice = choiceFrom(orders, pick)!;
assert.deepEqual(choice, {
  asked: "Make the orders screen easier to scan", screen: "Orders",
  picked: { label: "B", title: "Dense table", summary: "Dense table summary" },
  over: [{ title: "Cards", summary: "Cards summary" }, { title: "Split view", summary: "Split view summary" }],
});
assert.equal(choiceFrom(orders, { optionMessageId: "r1", optionId: "Z" }), undefined);
assert.equal("screen" in choiceFrom(thread([first], { targetName: null }), pick)!, false);

// "More like B" grows a second round from B, so B did not lose.
const second = round("r2", [option("A", "Dense table with filters"), option("B", "Dense table with totals")], pick);
const grown = thread([first, second]);
assert.deepEqual(titles(choiceFrom(grown, { optionMessageId: "r2", optionId: "A" })!.over), ["Dense table with totals", "Cards", "Split view"]);
assert.deepEqual(titles(choiceFrom(grown, pick)!.over), ["Dense table with filters", "Dense table with totals", "Cards", "Split view"], "going back to B passes over what came after it");
// Refining an idea often keeps its name.
const third = round("r3", [option("A", "dense table "), option("B", "Tree")], pick);
assert.deepEqual(titles(choiceFrom(thread([first, third]), { optionMessageId: "r3", optionId: "A" })!.over), ["Tree", "Cards", "Split view"], "an idea never loses to its own name");
const loop = thread([round("r1", [option("A", "One")], { optionMessageId: "r2", optionId: "A" }), round("r2", [option("A", "Two")], { optionMessageId: "r1", optionId: "A" })]);
assert.deepEqual(choiceFrom(loop, { optionMessageId: "r1", optionId: "A" })!.over, [], "a damaged thread still ends");
const long = choiceFrom(thread(Array.from({ length: 9 }, (_, i) => round(`r${i}`, [option("A", `Idea ${i}`, "s".repeat(600))])), { prompt: "p".repeat(4000) }), { optionMessageId: "r0", optionId: "A" })!;
assert.deepEqual([long.asked.length, long.picked.summary.length, long.over.length], [400, 300, 8]);
assert.equal(long.over[0]!.title, "Idea 8", "the newest ideas come first");
const longest = thread(Array.from({ length: 40 }, (_, i) => round(`r${i}`, [option("A", `Idea ${i}`)])));
assert.equal(choiceFrom(longest, { optionMessageId: "r0", optionId: "A" })!.over.length, 24);

// Agents change one thing per option, so a whole round can share one name.
const alike = round("r4", [option("A", "Orders table", "Tight rows"), option("B", "Orders table", "Zebra rows"), option("C", "Orders table", "Tall rows")]);
assert.deepEqual(choiceFrom(thread([first, alike]), { optionMessageId: "r4", optionId: "B" })!.over.map(({ summary }) => summary),
  ["Tight rows", "Tall rows", "Cards summary", "Dense table summary", "Split view summary"]);
// The same losing idea shown again counts once, in its newest form.
const again = round("r5", [option("A", "Timeline"), option("B", "Cards", "Smaller cards")]);
assert.deepEqual(choiceFrom(thread([first, again]), { optionMessageId: "r5", optionId: "A" })!.over.map(({ summary }) => summary),
  ["Smaller cards", "Dense table summary", "Split view summary"]);

// Limits can land inside an emoji. Convex refuses half of one, which would block the approval.
const half = "🎨".slice(0, 1);
const cut = choiceFrom(thread([round("r1", [option("A", `Bold ${half}`, `${"s".repeat(298)}🎨${"s".repeat(50)}`), option(`B${half}`, `Calm 🎨`)])],
  { prompt: `${"p".repeat(398)}🎨${"p".repeat(50)}`, targetName: `Orders ${half}` }), { optionMessageId: "r1", optionId: "A" })!;
assert.doesNotMatch(JSON.stringify(cut), /\\ud[89a-f]/i, "no half characters");
assert.equal(cut.over[0]!.title, "Calm 🎨", "a whole emoji stays");

const approval = (extra: Partial<ApprovedChoice> = {}): ApprovedChoice => ({
  directionId: "orders", pickedOptionMessageId: "r1", optionId: "B", approvedAt: Date.UTC(2026, 11, 14, 12), annotations: "", choice, ...extra,
});
assert.equal(pastChoices([]), undefined);
const told = pastChoices([approval({ reason: " People scan 50 rows ", annotations: "Keep the filters" })])!;
assert.deepEqual(told.choices, [{
  chosenOn: "2026-12-14", directionId: "orders", screen: "Orders", asked: choice.asked,
  chose: { title: "Dense table", summary: "Dense table summary" }, over: choice.over, why: "People scan 50 rows", notes: "Keep the filters",
}]);
assert.equal(told.olderChoicesLeftOut, undefined);
const silent = pastChoices([approval({ reason: "  " })])!.choices[0]!;
assert.equal("why" in silent || "notes" in silent, false, "no reason stays no reason");

// Approvals from before this record existed are read from their thread while it is there.
const old = approval({ choice: undefined });
assert.deepEqual(titles(pastChoices([old], [orders])!.choices[0]!.over), ["Cards", "Split view"]);
assert.equal(pastChoices([old], []), undefined);
// Ideas shown after the approval are still being decided. They did not lose.
const later = { ...round("r9", [option("A", "Table with filters"), option("B", "Table with totals")], pick), createdAt: "2026-12-15T09:00:00.000Z" };
assert.deepEqual(titles(pastChoices([old], [thread([first, later])])!.choices[0]!.over), ["Cards", "Split view"]);
assert.doesNotMatch(choicesAsText([old], [thread([first, later])]), /Table with/);
const early = { ...first, createdAt: "2026-12-14T12:00:05.000Z" };
assert.equal(pastChoices([old], [thread([early])])!.choices[0]!.chose.title, "Dense table", "a clock a few seconds ahead does not hide the pick");
assert.equal(pastChoices([old]), undefined);

const many = pastChoices(Array.from({ length: 13 }, (_, i) => approval({ directionId: `d${i}`, reason: "r".repeat(2000), annotations: "n".repeat(16_000) })))!;
assert.deepEqual([many.choices.length, many.choices[0]!.directionId, many.olderChoicesLeftOut], [10, "d0", 3]);
assert.deepEqual([many.choices[0]!.why!.length, many.choices[0]!.notes!.length], [1000, 500]);

const wide = pastChoices([approval({ choice: { ...choice, over: Array.from({ length: 9 }, (_, i) => ({ title: `Lost ${i}`, summary: "" })) } })])!.choices[0]!;
assert.deepEqual([wide.over.length, wide.over[0]!.title, wide.olderIdeasLeftOut], [6, "Lost 0", 3]);

assert.equal(choicesAsText([]), "");
assert.match(choicesAsText([approval({ choice: { ...choice, picked: { ...choice.picked, title: "Dense\n## table" } } })]), /^## Dense ## table · Orders$/m, "a name cannot add its own heading");
const text = choicesAsText([approval({ reason: "People scan\n50 rows" }), approval({ choice: { ...choice, screen: undefined, over: [] } }), old]);
assert.equal(text, `# Design choices

Approved in Studio OS, newest first. Follow these on similar screens unless the builder asks for something else.

## Dense table · Orders

- Date: 14 Dec 2026
- Asked: Make the orders screen easier to scan
- Chose: Dense table. Dense table summary
- Not chosen: Cards. Cards summary
- Not chosen: Split view. Split view summary
- Why: People scan 50 rows

## Dense table

- Date: 14 Dec 2026
- Asked: Make the orders screen easier to scan
- Chose: Dense table. Dense table summary
`);

console.log("past choices proof passed");
