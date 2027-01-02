/** The editor reads a dev script to learn which framework an app uses. It never runs it, and says what it leaves out. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareEditor } from "../../lib/cloud/runner/editor-plan";
import { prepare } from "../../lib/cloud/runner/plan";
import { startOf } from "../../lib/cloud/runner/start";
import { ownerMessage } from "../../lib/editor/cloud/owner-errors";

const scripts = { "mask:watch": "node mask.js", web: "next dev -p 3000", ui: "vite", "dev:db": "turso dev", "dev:next": "next dev --turbopack", loop: "npm run loop" };
const start = (dev: string) => startOf({ ...scripts, dev });

test("a dev script says which framework it starts, and what else it does", () => {
  for (const [dev, framework, skipped = []] of [
    ["next dev", "next"], ["next dev --turbopack -p 8000", "next"], ["npx next dev .", "next"], ["npm run web", "next"], ["yarn web", "next"],
    ["vite", "vite"], ["vite dev --port 3000 --open", "vite"], ["vite --host 0.0.0.0 --mode staging", "vite"],
    ["cross-env INIT_CWD=$PWD next dev", "next", ["INIT_CWD=…"]],
    ["NODE_OPTIONS='--max-old-space-size=8192 --inspect' vite dev --port ${PORT:-8082}", "vite", ["NODE_OPTIONS=…"]],
    ["concurrently \"contentlayer dev\" \"next dev\"", "next", ["contentlayer dev"]],
    ["concurrently -r -n a,b \"yarn run mask:watch\" \"npm:web\"", "next", ["yarn run mask:watch"]],
    ["npm-run-all -p -l dev:*", "next", ["dev:db"]], ["npm-run-all --parallel watch -n web", "next", ["watch"]],
    ["npm run web -- --hostname 0.0.0.0", "next"],
    ["run-p db:file dev:*", "next", ["db:file", "dev:db"]],
    ["pnpm icons:dev & next dev --port 4000", "next", ["pnpm icons:dev"]],
    ["pnpm prisma:generate && concurrently --kill-others \"next dev --port 8888\"", "next", ["pnpm prisma:generate"]],
    ["concurrently \"cd api && node server.js\" \"cd . && vite\"", "vite", ["cd api && node server.js", "cd ."]],
    ["API_KEY=secret_token node seed.js && vite", "vite", ["API_KEY=… node seed.js"]],
  ] as [string, string, string[]?][]) assert.deepEqual(start(dev), { framework, skipped }, dev);
});

test("a command shows how it starts, and never a value", () => {
  for (const other of ["API_KEY='secret value' node seed.js", 'API_KEY="secret value" node seed.js', "API_KEY=secret\\ value node seed.js", "docker run -e 'API_KEY=secret value' db",
    "docker run -e \"API_KEY=secret value\" db", "sh -c 'API_KEY=\"secret value\" node seed.js'", "node seed.js --key=secret", "node seed.js --key='secret value'", "migrate postgres://me:secret@db/shop",
    "node seed.js --token secret", "node seed.js -t secret value", "node seed.js --token 'secret value'", "sh -c 'node seed.js --token secret'", "node seed.js me:secret@db", "node seed.js \"secret\"", "node seed.js 'secret'", "node seed.js se\"cret\" value", "node seed.js sec\\ret value"])
    for (const dev of [other + " & vite", "concurrently " + JSON.stringify(other) + " vite", "npm-run-all --parallel other ui && " + other]) {
      const start = startOf({ ...scripts, other, dev });
      assert.equal(start?.framework, "vite", dev);
      assert.doesNotMatch(start!.skipped.join(), /sec|cret|value/, dev);
      assert.match(start!.skipped.join(), /node seed\.js|docker run|sh …|migrate/, dev);
    }
  assert.equal(start("vite & API_KEY='secret value"), undefined);
  assert.deepEqual(start("npx -y prisma generate --watch & docker compose -f db.yml up & node ./scripts/seed.js & vite")?.skipped,
    ["npx prisma generate …", "docker compose …", "node ./scripts/seed.js"]);
});

test("a password is hidden wherever it stands", () => {
  const scripts = { icons: "node icons.js", ui: "vite" };
  for (const other of ["login", "node seed.js", "npx prisma db push", "npm run icons", "npm login", "yarn exec turso dev", "API_KEY=x docker compose up", "cd api && node server.js", "cross-env A=b tsx watch seed.ts"]) {
    const words = other.split(" "), programs = /^(?:npx|npm|yarn|exec|run|cd|cross-env|&&|\w+=.*)$/;
    // A program, a script or a folder that is called like a password isn't one.
    for (let at = 1; at <= words.length; at++) if (!programs.test(words[at - 1])) for (const secret of ["hunter2", "aB3.x-9_z", "sk-live:9/+", "$KEY", "correct horse"]) {
      const command = [...words.slice(0, at), secret, ...words.slice(at)].join(" ");
      for (const dev of [command + " & vite", "concurrently " + JSON.stringify(command) + " vite", "run-p other ui", "npm run other & vite"]) {
        const said = startOf({ ...scripts, other: command, dev })?.skipped.join() ?? "";
        // An app that starts after going to another folder is refused.
        assert(said || command.startsWith("cd "), dev);
        for (const word of secret.split(" ")) assert(!said.includes(word), dev + " shows " + said);
      }
    }
  }
  for (const dev of ["run-p icons ui -- hunter2", "concurrently -P \"node seed.js {1}\" vite -- hunter2"]) assert.doesNotMatch(startOf({ ...scripts, dev })!.skipped.join(), /hunter2/);
  assert.deepEqual(startOf({ ...scripts, dev: "npm run nothing icons & npx prisma db push & login icons & vite" })?.skipped, ["npm run nothing icons", "npx prisma db push", "login icons"]);
});

test("a script that starts something else, or another folder or config, is not guessed at", () => {
  for (const dev of ["turbo run dev", "node server.js", "next start", "next dev apps/web", "vite build --watch", "vite ./site", "vite --config other.config.ts", "vite -c other.config.ts",
    "pnpm --filter web dev", "cd apps/web && next dev", "npm run db; cd web && npm run web", "echo 'next dev'", "npm run loop", "npm run ui -- --config other.config.ts", "yarn ui ./site", "npm run nothing", "remix vite:dev", ""]) assert.equal(start(dev), undefined, dev);
});

test("scripts that call each other, or are huge, are refused quickly", () => {
  const many = Object.fromEntries(Array.from({ length: 3_000 }, (_, i) => ["s" + i, "run-p * *"]));
  const began = performance.now();
  for (const [dev, scripts] of [["run-p *", many], ["run-p * & next dev", many], ["\"" + "\\\"".repeat(1_000_000) + " && vite", {}],
    ["run-p " + "*a".repeat(400) + " & vite --open", { ["a".repeat(100_000)]: "vite" }]] as const) {
    const start = startOf({ ...scripts, dev });
    assert((start?.skipped ?? []).join().length < 20_000, dev.slice(0, 30));
  }
  assert(performance.now() - began < 1_000, "Took " + (performance.now() - began) + " ms");
  assert.equal(startOf({ ...many, dev: "run-p *" }), undefined);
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
