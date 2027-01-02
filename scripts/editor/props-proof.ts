/** Which components a file has and which values each one asks for, read without running it. */
import assert from "node:assert/strict";
import { tailwindRule } from "../../lib/editor/source/next-tailwind";
import { pagePath, pageTitle } from "../../lib/editor/cloud/pages";
import { componentsIn, passedOn, sendsOn } from "../../lib/editor/source/exports";
import { inspectComponents, propsIn } from "../../lib/editor/source/props";
import { quietNote } from "../../lib/editor/source/services";
import { hostedRequest } from "../../lib/editor/cloud/session";

assert.deepEqual(componentsIn("function Card() {}\nconst helper = 1;\nexport { Card };"), ["Card"]);
assert.deepEqual(componentsIn("const Card = () => null, x = 1;\nexport {\n  Card as Panel,\n  Card as default,\n};"), ["default", "Panel"]);
assert.deepEqual(componentsIn("export let Card = memo(Inner);\nexport const FAQ = () => null;\nexport const API_URL = '';"), ["Card", "FAQ"]);
assert.deepEqual(passedOn("export { default } from '../ui/Home';"), { name: "default", from: "../ui/Home" });
assert.deepEqual(passedOn("export { Home as default, metadata } from '../ui/Home';"), { name: "Home", from: "../ui/Home" });
assert.equal(passedOn("export { default as Home } from '../ui/Home';"), undefined);
assert.deepEqual(componentsIn("export { Card } from './Card';\nexport { Missing };\nexport type { Props };"), []);

const brief = (code: string, name: string, file = "Card.tsx") => propsIn(code, file)(name).map(({ name, kind, required, choices }) => [name, kind, required, ...(choices ? [choices] : [])]);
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

const issue = (source: string, name = "Card") => inspectComponents(source, "Card.tsx")(name).issue;
assert.equal(issue("export default async function Page() { return <div/> }", "default"), "async");
assert.equal(issue("const Item = async () => <div/>; export { Item as Card };"), "async");
assert.equal(issue("export const Card = memo(async () => <div/>);"), "async");
assert.equal(issue("async function load() {} export function Card(){ return <div/> }"), undefined);
assert.equal(issue("import type { Foo } from 'next/server'; export const Card=()=> <div/>"), undefined);
for (const statement of ["'use server';", "import 'server-only';", "import {headers} from 'next/headers';", "import fs from 'node:fs';"])
  assert.equal(issue(statement + " export function Card(){ return <div/> }"), "server");

const rule = 'module.exports = {turbopack:{rules:{"*.css":{loaders:["@tailwindcss/turbopack"]}}}}';
assert(tailwindRule(rule));
assert(!tailwindRule(rule.replace("*.css", "*.scss")));
assert(!tailwindRule(rule.replace("loaders:[", 'loaders:["other",')));
assert(!tailwindRule(rule.replace("loaders:", "condition: true, loaders:")));
assert(!tailwindRule(rule.replace("module.exports =", "const unused =")));

// Names and paths people can read, however the router writes them.
for (const [route, title, path] of [["/", "Home", "/"], ["/beta/request", "Beta request", "/beta/request"], ["/app/settings/api-keys", "Settings API keys", "/app/settings/api-keys"],
  ["/sign-in/[[...sign-in]]", "Sign in", "/sign-in"], ["/orders/[id]", "Orders detail", "/orders/…"], ["/[[...all]]", "Home", "/"], ["/:id", "Detail", "/…"]])
  assert.deepEqual([pageTitle(route), pagePath(route)], [title, path]);
assert(sendsOn("export default async function Page({ params }: { params: Promise<{ id: string }> }) { redirect('/app?' + (await params).id); }"));
assert(!sendsOn("export default async function Page() { if (!(await user())) redirect('/in'); return <main>Hi</main>; }"));
assert.equal(quietNote(["import { useState } from 'react';", "import {\n  useAuth,\n} from '@clerk/nextjs';"]), "Opens signed out");
assert.equal(quietNote(['import { useQuery, useConvexAuth } from "convex/react";']), "Opens signed out");
assert.equal(quietNote(['import { useMutation, useQuery } from "convex/react";']), "Opens without live data");
assert.equal(quietNote(['import { useMutation } from "convex/react";', 'import { auth } from "@clerk/nextjs/server";']), undefined);

const build = (props: unknown) => hostedRequest.safeParse({ action: "build", projectId: "p", entry: { file: "src/Card.tsx", name: "Card" }, runs: "a".repeat(64), props }).success;
assert.ok(build({ confidence: 0.85, "aria-label": "Sure", rows: [{ id: 1 }], none: null }));
for (const bad of [{ "a b": 1 }, { "x\"}": 1 }, { big: "x".repeat(20_001) }, "code"]) assert.ok(!build(bad), JSON.stringify(bad).slice(0, 40));
const sly = hostedRequest.parse({ action: "build", projectId: "p", entry: { file: "src/Card.tsx", name: "Card" }, runs: "a".repeat(64), props: JSON.parse('{"__proto__":{"x":1},"ok":1}') });
assert.equal(JSON.stringify("props" in sly && sly.props), '{"ok":1}');

console.log("PASS component exports, the values they ask for, and what is accepted as a value");
