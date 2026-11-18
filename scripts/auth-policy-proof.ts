/**
 * Proof gate: the admin role needs a verified, allowlisted email, and sign-in
 * redirects are accepted only on the site's own origin.
 *
 * Run: npm run proof:auth-policy
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isVerifiedAllowlistedAdmin, resolveAuthRedirect } from "../convex/authPolicy";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string) {
  return readFileSync(join(root, relative), "utf8");
}

const cases: Array<[string, () => void]> = [];
function check(name: string, fn: () => void) {
  cases.push([name, fn]);
}

const allowlist = new Set(["owner@example.com"]);

check("verified, allowlisted email is admin", () => {
  assert.equal(isVerifiedAllowlistedAdmin({ email: "owner@example.com", emailVerificationTime: 1 }, allowlist), true);
});
check("allowlisted email without verification is not admin", () => {
  assert.equal(isVerifiedAllowlistedAdmin({ email: "owner@example.com" }, allowlist), false);
});
check("verified email not on the list is not admin", () => {
  assert.equal(isVerifiedAllowlistedAdmin({ email: "someone@example.com", emailVerificationTime: 1 }, allowlist), false);
});
check("mixed-case stored email with verification is admin", () => {
  assert.equal(isVerifiedAllowlistedAdmin({ email: "Owner@Example.COM", emailVerificationTime: 1 }, allowlist), true);
});
check("null user is not admin", () => {
  assert.equal(isVerifiedAllowlistedAdmin(null, allowlist), false);
});

const site = "https://studio-os.io";

check("no redirectTo goes to the site", () => {
  assert.equal(resolveAuthRedirect(site, undefined), site);
});
check("relative path is joined to the site", () => {
  assert.equal(resolveAuthRedirect(site, "/canvas?project=abc"), "https://studio-os.io/canvas?project=abc");
});
check("same-origin absolute URL is kept", () => {
  assert.equal(resolveAuthRedirect(site, "https://studio-os.io/home"), "https://studio-os.io/home");
});
check("different host that starts with the site text goes to the site", () => {
  assert.equal(resolveAuthRedirect(site, `${site}.example.org/x`), site);
});
check("site as user-info of another host goes to the site", () => {
  assert.equal(resolveAuthRedirect(site, `${site}@example.org/x`), site);
});
check("protocol-relative URL goes to the site", () => {
  assert.equal(resolveAuthRedirect(site, "//example.org/x"), site);
});
check("a string that is not a URL goes to the site", () => {
  assert.equal(resolveAuthRedirect(site, "not a url"), site);
});
check("site with a trailing slash behaves the same", () => {
  const slashed = `${site}/`;
  assert.equal(resolveAuthRedirect(slashed, undefined), site);
  assert.equal(resolveAuthRedirect(slashed, "/canvas?project=abc"), "https://studio-os.io/canvas?project=abc");
  assert.equal(resolveAuthRedirect(slashed, "https://studio-os.io/home"), "https://studio-os.io/home");
  assert.equal(resolveAuthRedirect(slashed, `${site}.example.org/x`), site);
  assert.equal(resolveAuthRedirect(slashed, `${site}@example.org/x`), site);
  assert.equal(resolveAuthRedirect(slashed, "//example.org/x"), site);
});

check("convex/auth.ts uses the origin check", () => {
  const src = read("convex/auth.ts");
  assert.match(src, /resolveAuthRedirect\(site, redirectTo\)/);
  assert.doesNotMatch(src, /startsWith\(site\)/);
});
check("convex/authHelpers.ts gates the role on a verified email", () => {
  assert.match(read("convex/authHelpers.ts"), /isVerifiedAllowlistedAdmin\(fresh, adminEmails\(\)\)/);
});

for (const [name, fn] of cases) {
  fn();
  console.log(`ok - ${name}`);
}
console.log(`auth-policy proof: ${cases.length}/${cases.length} passed`);
