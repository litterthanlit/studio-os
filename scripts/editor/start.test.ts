/** The editor reads a dev script to learn which framework an app uses. It never runs it, and says what it leaves out. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { prepare } from "../../lib/cloud/runner/plan";
import { startOf } from "../../lib/cloud/runner/start";
import { ownerMessage } from "../../lib/editor/cloud/owner-errors";

const scripts = { "mask:watch": "node mask.js", web: "next dev -p 3000", "dev:db": "turso dev", "dev:next": "next dev --turbopack", loop: "npm run loop" };
const start = (dev: string) => startOf({ ...scripts, dev });

test("a dev script says which framework it starts, and what else it does", () => {
  for (const [dev, framework, skipped = []] of [
    ["next dev", "next"], ["next dev --turbopack -p 8000", "next"], ["npx next dev .", "next"], ["npm run web", "next"], ["yarn web", "next"],
    ["vite", "vite"], ["vite dev --port 3000 --open", "vite"], ["vite --host 0.0.0.0 --mode staging", "vite"],
    ["cross-env INIT_CWD=$PWD next dev", "next", ["INIT_CWD=…"]],
    ["NODE_OPTIONS='--max-old-space-size=8192 --inspect' vite dev --port ${PORT:-8082}", "vite", ["NODE_OPTIONS=…"]],
    ["concurrently \"contentlayer dev\" \"next dev\"", "next", ["contentlayer dev"]],
    ["concurrently -r -n a,b \"yarn run mask:watch\" \"npm:web\"", "next", ["yarn run mask:watch"]],
    ["run-p db:file dev:*", "next", ["db:file", "dev:db"]],
    ["pnpm icons:dev & next dev --port 4000", "next", ["pnpm icons:dev"]],
    ["pnpm prisma:generate && concurrently --kill-others \"next dev --port 8888\"", "next", ["pnpm prisma:generate"]],
    ["concurrently \"cd api && node server.js\" \"cd . && vite\"", "vite", ["cd api && node server.js", "cd ."]],
    ["API_KEY=secret_token node seed.js && vite", "vite", ["API_KEY=… node seed.js"]],
  ] as [string, string, string[]?][]) assert.deepEqual(start(dev), { framework, skipped }, dev);
});

test("a script that starts something else, or another folder or config, is not guessed at", () => {
  for (const dev of ["turbo run dev", "node server.js", "next start", "next dev apps/web", "vite build --watch", "vite ./site", "vite --config other.config.ts", "vite -c other.config.ts",
    "pnpm --filter web dev", "cd apps/web && next dev", "npm run db; cd web && npm run web", "echo 'next dev'", "npm run loop", "npm run nothing", "remix vite:dev", ""]) assert.equal(start(dev), undefined, dev);
});

test("the editor opens such an app under the same permission, and Play keeps its own rule", () => {
  const json = (value: object) => Buffer.from(JSON.stringify(value));
  const locked = (name: string) => ({ version: "1.0.0", resolved: `https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz`, integrity: "sha512-" + "A".repeat(86) + "==" });
  const files = (dev: string) => ({
    "package.json": json({ scripts: { dev }, dependencies: { react: "1.0.0", "react-dom": "1.0.0" }, devDependencies: { vite: "1.0.0" } }),
    "package-lock.json": json({ lockfileVersion: 3, packages: { "": {}, ...Object.fromEntries(["react", "react-dom", "vite"].map(name => ["node_modules/" + name, locked(name)])) } }),
  });
  const plain = prepareEditor(files("vite"), ""), custom = prepareEditor(files("node seed.js && vite --port 3000"), "");
  assert.deepEqual([plain.skipped, custom.skipped], [[], ["node seed.js"]]);
  assert.equal(custom.commands, plain.commands, "The owner said yes to what runs, and that is the same");
  assert.doesNotMatch(custom.install + custom.generators.join(), /seed/);
  assert.throws(() => prepare(files("node seed.js && vite"), ""), /plain “vite” or “next dev”/);
  assert.throws(() => prepareEditor(files("turbo run dev"), ""), (error: Error) => {
    assert.match(ownerMessage(error.message, 422, "catalog"), /starts Vite or Next\.js in the app’s own folder/);
    return true;
  });
});
