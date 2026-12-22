/** What the owner is asked, what they are told, and what reaches their agent. Runs offline. */
import assert from "node:assert/strict";
import { sanitizeDirectionMessage } from "../lib/canvas/agent-direction";
import type { AgentDirection } from "../lib/canvas/unified-canvas-state";
import { agentMessage, approvalStep, fixMessage, openFix, withOpenFixes } from "../lib/verify/approval-step";
import { describeDifference, type Pixels } from "../lib/verify/picture-difference";

const approved = { approvalId: "a1", current: true };
const answer = { acceptedAt: 1 };

assert.equal(approvalStep(approved), "building");
assert.equal(approvalStep({ ...approved, pendingImplementationCaptureId: "c1" }), "look");
assert.equal(approvalStep({ ...approved, implementationCaptureId: "c1" }), "look", "the owner need not wait for the check");
assert.equal(approvalStep({ ...approved, pendingImplementationCaptureId: "c1", uncheckedAcceptance: answer }), "finishing");
assert.equal(approvalStep({ ...approved, implementationCaptureId: "c1", uncheckedAcceptance: answer }), "finishing");
assert.equal(approvalStep({ ...approved, implementationCaptureId: "c1", latestReview: {} }), "look");
assert.equal(approvalStep({ ...approved, implementationCaptureId: "c1", latestReview: { acceptance: answer } }), "accepted");
assert.equal(approvalStep({ ...approved, implementationCaptureId: "c1", latestReview: {}, verifiedAt: 1 }), "matches");
assert.equal(approvalStep({ ...approved, current: false, implementationCaptureId: "c1" }), "replaced");

const linked = { ...approved, implementationCaptureId: "c1", latestReview: {} };
const fix = fixMessage({ approval: linked, name: "B · Table", request: " Darker button " });
assert.equal(approvalStep(linked, [fix]), "building", "a request to fix answers the question");
assert.equal(approvalStep({ ...linked, implementationCaptureId: "c2" }, [fix]), "look", "a newer result is a new question");
assert.equal(approvalStep({ ...linked, approvalId: "a2" }, [fix]), "look", "a request belongs to one approval");
assert.equal(approvalStep({ ...linked, pendingImplementationCaptureId: "c3" }, [fix]), "look");
const unlinked = [1, 2].map(() => fixMessage({ approval: approved, name: "B", request: "" }));
assert.notEqual(unlinked[0]!.id, unlinked[1]!.id, "two requests are two messages");
assert.equal(openFix(approved, unlinked), unlinked[1], "the latest request counts");
assert.equal(approvalStep(linked, unlinked), "look", "a request made before this result was linked does not answer for it");
assert.equal(openFix(linked), undefined);

// Only what the server knows settles a request, so a lost reply, a second tab or an expired answer cannot leave it wrong.
const answers = [{ latestReview: { acceptance: answer } }, { uncheckedAcceptance: answer }, { verifiedAt: 1 }];
for (const done of answers) {
  assert.notEqual(approvalStep({ ...linked, ...done }, [fix]), "building", "an answer about the same result settles the request");
  const reopened = fixMessage({ approval: { ...linked, ...done }, name: "B", request: "Softer" });
  assert.equal(approvalStep({ ...linked, ...done }, [fix, reopened]), "building", "a request to fix a newer picture reopens a finished result");
}
const checked = { ...linked, ...answers[1] };
assert.equal(approvalStep({ ...linked, latestReview: { acceptance: answer } }, [fixMessage({ approval: checked, name: "B", request: "" })]), "building",
  "the check copies the owner's answer and settles nothing");
const answered = { ...linked, pendingImplementationCaptureId: "c2", uncheckedAcceptance: answer };
assert.equal(approvalStep(answered, [fix]), "finishing");
assert.equal(approvalStep(linked, [fix]), "building", "Undo or an expired picture brings the request back");

const threads = [{ id: "d", messages: [fix] }] as unknown as AgentDirection[];
const listed = [{ ...linked, directionId: "d" }, { ...answered, directionId: "d" }, { ...linked, directionId: "gone" }];
assert.deepEqual(withOpenFixes(listed, threads)!.map((a) => a.openFix), [fix.text, undefined, undefined], "agents read the same answer as the owner");
assert.equal(withOpenFixes(null, threads), null);
assert.match(unlinked[0]!.text, /Match my pick/);
assert.match(fix.text, /B · Table[\s\S]*Darker button/);
const approval = { approvalId: "k".repeat(32), implementationCaptureId: "j".repeat(32), current: true, uncheckedAcceptance: { acceptedAt: Date.now() } };
const long = fixMessage({ approval, name: "n".repeat(130), request: "r".repeat(2000) });
assert.deepEqual(sanitizeDirectionMessage(long), long, "saving keeps the request and the ID it is found by");

for (const kind of ["build", "fix", "link", "check"] as const) {
  const text = agentMessage(kind, { projectId: "p1", approvalId: "a1", fix: fix.text, openApp: "npx look" });
  assert.match(text, /project p1, approval a1/);
  assert.equal(text.includes("Darker button"), kind === "fix");
  assert.equal(text.endsWith("\nnpx look"), kind === "build" || kind === "fix", "the command stands alone on the last line");
  assert.equal(text.includes("pending capture"), kind === "link", "a linked result cannot be linked again");
}

const [width, height] = [640, 480];
function screen(...boxes: Array<[x: number, y: number, width: number, height: number, value: number]>): Pixels {
  const data = new Uint8ClampedArray(width * height * 4).fill(200);
  for (const [left, top, w, h, value] of boxes) {
    for (let y = top; y < top + h; y++) data.fill(value, (y * width + left) * 4, (y * width + left + w) * 4);
  }
  return { width, height, data };
}
const describe = (...boxes: Parameters<typeof screen>) => describeDifference(screen(), screen(...boxes))!;
const inside = (box: number[], area: { x: number; y: number; width: number; height: number }) =>
  area.x <= box[0]! && area.y <= box[1]! && area.x + area.width >= box[0]! + box[2]! && area.y + area.height >= box[1]! + box[3]!;

assert.deepEqual(describe(), { sentence: "It matches your pick exactly.", areas: [] });
const button = [40, 400, 120, 40, 100] as const;
const one = describe([...button]);
assert.equal(one.sentence, "One area looks different, in the bottom left.");
assert.equal(one.areas.length, 1);
assert.ok(inside([...button], one.areas[0]!), "the mark covers the change");
assert.equal(describe([636, 476, 4, 4, 0]).areas[0]!.x + describe([636, 476, 4, 4, 0]).areas[0]!.width, width, "a mark stays on the picture");
assert.notEqual(describe([300, 200, 1, 1, 201]).sentence, describe().sentence, "one pixel is never called a match");
assert.match(describe([300, 200, 1, 1, 201]).sentence, /very slightly different color, in the middle/);
assert.match(describe([0, 0, width, height, 205]).sentence, /colors are very slightly different/);
assert.equal(describe([40, 20, 60, 20, 0], [500, 300, 60, 20, 0]).sentence, "Two areas look different.");
assert.equal(describe([40, 20, 9, 14, 0], [60, 20, 9, 14, 0], [80, 20, 9, 14, 0]).areas.length, 1, "letters of a word are one area");
assert.equal(describe([40, 400, 120, 40, 100], [500, 40, 60, 60, 205]).sentence, one.sentence, "a clear change is not hidden by a faint one");
const letters = Array.from({ length: 8 }, (_, i) => [60 + (i % 4) * 150, i < 4 ? 40 : 300, 12, 12, 0] as [number, number, number, number, number]);
assert.deepEqual(describe(...letters), { sentence: "There are small differences across the screen.", areas: [] });
const blocks = Array.from({ length: 8 }, (_, i) => [20 + (i % 4) * 160, i < 4 ? 20 : 280, 90, 90, 0] as [number, number, number, number, number]);
assert.equal(describe(...blocks).sentence, "Many areas look different.", "a fifth of the screen is not a small difference");
assert.deepEqual(describe([0, 0, width, 400, 0]), { sentence: "Much of the screen looks different.", areas: [] });
assert.equal(describeDifference(screen(), { ...screen(), width: 480, height: 640 }), null);
const start = performance.now();
const [largest, changed] = [0, 255].map((value) => ({ width: 2560, height: 2000, data: new Uint8ClampedArray(2560 * 2000 * 4).fill(value) }));
describeDifference(largest!, changed!);
assert.ok(performance.now() - start < 2000, "the largest picture is described without a noticeable wait");
console.log("proof:approval-step passed");
