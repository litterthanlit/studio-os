import assert from "node:assert/strict";
import { highlightChanges } from "../app/canvas-v1/components/ApprovalDiff";

function frame() {
  return { width: 3, height: 2, data: new Uint8ClampedArray(24).fill(128) };
}

const target = frame();
const identical = frame();
assert.equal(highlightChanges(target, identical), 0);
assert.deepEqual([...identical.data.slice(0, 4)], [213, 213, 213, 255]);

const result = frame();
// Single-channel changes, alpha only, multiple channels at once, and the final pixel.
for (const index of [0, 5, 10, 15, 20, 21, 22, 23]) result.data[index]++;
assert.equal(highlightChanges(target, result), 5);
for (const pixel of [0, 1, 2, 3, 5]) {
  assert.deepEqual([...result.data.slice(pixel * 4, pixel * 4 + 4)], [220, 0, 100, 255]);
}
assert.deepEqual(result.data.slice(16, 20), identical.data.slice(16, 20));
assert.deepEqual(target, frame());

const rotated = { ...frame(), width: 2, height: 3 };
assert.equal(highlightChanges(target, rotated), null);
assert.deepEqual(rotated.data, frame().data);
console.log("Approval diff passed for identical pixels, RGBA changes, unchanged target and mismatched bounds.");
