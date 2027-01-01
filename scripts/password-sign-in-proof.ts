/**
 * Proof gate: a failed email and password sign-in reaches the page as a code that production Convex
 * does not hide, and the page says what is wrong and what to do next.
 *
 * Run: npm run proof:password-sign-in
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { parseEnv } from "node:util";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { describePasswordError, passwordErrorCode, type PasswordFlow } from "../lib/auth/password-sign-in";

const cases: Array<[string, () => void | Promise<void>]> = [];
function check(name: string, fn: () => void | Promise<void>) {
  cases.push([name, fn]);
}

const deployment = convexTest(schema, {
  "/convex/_generated/api.ts": () => import("../convex/_generated/api"),
  "/convex/auth.ts": () => import("../convex/auth"),
});
const password = (flow: PasswordFlow, email: string, secret: string) =>
  deployment.action(api.auth.signIn, { provider: "password", params: { flow, email, password: secret } });
async function failure(flow: PasswordFlow, email: string, secret: string) {
  const error = await password(flow, email, secret).then(() => assert.fail("signed in"), (reason: unknown) => reason);
  assert.ok(error instanceof ConvexError, `production Convex would hide this error: ${error}`);
  const data = typeof error.data === "string" ? JSON.parse(error.data) : error.data;
  return { code: data.code as string, ...describePasswordError(new ConvexError(data), flow) };
}

check("a slow sign-in service gives a retry without suggesting the password was wrong", () => {
  const reason = "Uncaught Error: Function execution timed out (maximum duration: 1s)";
  const code = passwordErrorCode(reason);
  assert.equal(code, "PASSWORD_SERVICE_TIMEOUT", "Return a public code before the service hides the message");
  for (const flow of ["signUp", "signIn"] as const) {
    const problem = describePasswordError(new ConvexError({ code }), flow);
    assert.deepEqual(describePasswordError(new Error(reason), flow), problem);
    assert.match(problem.title, /too long/);
    assert.match(problem.detail!, /try again/i);
    assert.doesNotMatch(problem.title + problem.detail, /email|password|execution|function|1s/i);
  }
});
check("an existing email with the wrong password is told so on Create account", async () => {
  const { tokens } = await password("signUp", "nick@example.com", "right password");
  assert.ok(tokens, "a new email gets an account");
  const problem = await failure("signUp", "nick@example.com", "wrong password");
  assert.equal(problem.code, "PASSWORD_ACCOUNT_EXISTS");
  assert.match(problem.title, /^Wrong password\. This email already has an account/);
  assert.match(problem.detail!, /a different email/);
  assert.doesNotMatch(problem.title + problem.detail, /sign in instead/i);
});
check("Create account with an existing email and its right password signs in", async () => {
  assert.ok((await password("signUp", "nick@example.com", "right password")).tokens);
});
check("Sign in answers the same for a wrong password and an unknown email", async () => {
  const wrong = await failure("signIn", "nick@example.com", "wrong password");
  assert.equal(wrong.code, "PASSWORD_MISMATCH");
  assert.deepEqual(await failure("signIn", "nobody@example.com", "wrong password"), wrong);
});
check("too many wrong passwords says to wait", async () => {
  let problem = await failure("signIn", "nick@example.com", "wrong password");
  for (let tries = 0; tries < 12 && problem.code === "PASSWORD_MISMATCH"; tries++) {
    problem = await failure("signIn", "nick@example.com", "wrong password");
  }
  assert.equal(problem.code, "PASSWORD_TOO_MANY_ATTEMPTS");
  assert.deepEqual(await failure("signUp", "nick@example.com", "wrong password"), problem);
  assert.match(problem.detail!, /Wait 10 minutes/);
});
check("a password the server finds too short says so", async () => {
  assert.equal((await failure("signUp", "short@example.com", "short")).code, "PASSWORD_TOO_SHORT");
});
check("an unexpected failure never shows its raw text", () => {
  const { title, detail } = describePasswordError(new Error("[CONVEX A(auth:signIn)] [Request ID: 1] Server Error"), "signIn");
  assert.doesNotMatch(`${title} ${detail}`, /CONVEX|Server Error/);
  assert.match(detail!, /try again.*send feedback/i);
  assert.doesNotMatch(detail!, /email|password/i, "The service can hide the reason for a timeout");
});

async function main() {
  process.env.CONVEX_SITE_URL = "https://auth-proof.convex.site";
  Object.assign(process.env, parseEnv(execFileSync("node", ["scripts/generate-convex-auth-keys.mjs"], { encoding: "utf8" })));
  for (const [name, fn] of cases) {
    await fn();
    console.log(`ok - ${name}`);
  }
  console.log(`password-sign-in proof: ${cases.length}/${cases.length} passed`);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
