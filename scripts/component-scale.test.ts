import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LiveComponentDecisionSchema, type BehaviorAssertion } from "../tests/live-component-verifier/contract/decision";
import { RepositoryFixtureSchema } from "../tests/live-component-verifier/contract/fixture";
import { runHeadlessBrowserVerification } from "../tests/live-component-verifier/src/browser-verifier";

test("the browser distinguishes a fully released button from a stuck or unmeasurable one", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-scale-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const readFixture = (file: string) => JSON.parse(readFileSync(path.join(
    "tests/live-component-verifier/fixtures/litt-md-registry", file,
  ), "utf8"));
  const fixture = RepositoryFixtureSchema.parse(readFixture("fixture.json"));
  const decision = LiveComponentDecisionSchema.parse(readFixture("decisions/registry-save-94.decision.json"));
  const entryFile = "buttons.html";
  writeFileSync(path.join(dir, entryFile), `<!doctype html>
    <style>
      button:active { scale: .94 }
      #stuck { transform: scale(.94) }
      #uneven { transform: scale(1, .7) }
      #combined { scale: .8; transform: scale(.5) }
    </style>
    <button id="rest">Save</button><button id="stuck">Stuck</button>
    <button id="uneven">Uneven</button><button id="combined">Combined</button>`);
  fixture.readySelector = "#rest";
  fixture.controls = Object.fromEntries(["rest", "stuck", "uneven", "combined"].map((id) => [id, { id, label: id, selector: "#" + id }]));
  fixture.controls.missing = { id: "missing", label: "Missing", selector: "#rest", styleTargetSelector: "#missing" };
  decision.exampleState.route = "/" + entryFile;
  decision.visualExpectations = [];
  const probe = (id: string, controlId: string, expected: number | "none", trigger: BehaviorAssertion["trigger"] = "idle"): BehaviorAssertion => ({
    id, controlId, label: id, trigger, category: "target-effect", holdMs: 50,
    measurement: { kind: "css-scale", expected, tolerance: 0.005 },
  });
  decision.behaviorAssertions = [
    probe("pressed", "rest", 0.94, "pointer-hold"),
    probe("released", "rest", 1, "pointer-press-release"),
    probe("literal-none", "rest", "none"),
    probe("unexpected-rest", "rest", 0.94),
    probe("still-scaled", "stuck", 1, "pointer-press-release"),
    probe("uneven", "uneven", 1),
    probe("combined", "combined", 0.4),
    probe("missing", "missing", 1),
  ];
  const { behaviorChecks } = await runHeadlessBrowserVerification({ distDir: dir, entryFile, fixture, decision });
  const checks = Object.fromEntries(behaviorChecks.map((check) => [check.id, check]));
  assert.equal(checks.pressed.status, "passed");
  assert.equal(checks.released.status, "passed", checks.released.reason);
  assert.equal(checks.released.observed, "1");
  assert.equal(checks["literal-none"].observed, "none");
  assert.equal(checks["literal-none"].status, "passed");
  assert.equal(checks["unexpected-rest"].status, "failed");
  assert.equal(checks["still-scaled"].status, "failed");
  assert.equal(checks.uneven.status, "unverified");
  assert.equal(checks.combined.status, "passed");
  assert.equal(checks.missing.status, "unverified");
});
