import assert from "node:assert/strict";
import { test } from "node:test";
import { importNotice } from "../lib/repo/setup-requests";

const connected = { source: "github" as const, fullName: "person/example", installationId: 1 };
const app = { framework: "vite-react" as const, linkedRepo: connected };
const home = { path: "/", status: "captured" as const };
test("an import explains which apps can be edited before leaving setup", () => {
  assert.match(importNotice({ ...app, framework: "astro" }, [home]), /Next.js.*Vite/);
  assert.match(importNotice({ ...app, linkedRepo: { ...connected, installationId: undefined } }, [home]), /connect.*GitHub/i);
  assert.match(importNotice({ ...app, linkedRepo: { ...connected, source: "folder-upload" } }, [home]), /folder/i);
  assert.equal(importNotice(app, [home]), "");
});
test("private pages and missing pictures are distinct from an unsupported app", () => {
  assert.match(importNotice(app, [home, { path: "/checkout", status: "failed", reason: "login_wall" }]), /signed out.*checkout/i);
  assert.match(importNotice(app, [home, { path: "/prices", status: "failed", reason: "timeout" }]), /prices.*time/i);
  assert.match(importNotice(app, []), /picture.*Edit/i);
});
