import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser } from "playwright";
import { openComponent, openParts } from "../../lib/editor/source/open";
import { issues } from "../../lib/editor/source/issues";

// Model a dual-purpose package like Clerk or Sentry. Exercise the actual
// bundler so both dead re-exports and surviving imports are tested.
export async function packageBoundaries() {
  // Vite sets NODE_ENV during build. Do not let it change the next npm ci.
  const env = process.env;
  const folder = mkdtempSync(join(process.cwd(), "build/next-package-"));
  const pkg = join(folder, "node_modules/mixed");
  const file = "Card.tsx";
  try {
    process.env = { ...env };
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "mixed", type: "module", sideEffects: false,
      browser: { "node:fs": false, "server-only": false, "next/headers": false } }));
    writeFileSync(join(pkg, "index.js"), [
      'export const label = "Browser label";',
      'export { session } from "./server.js";',
      'export { load } from "./dynamic.js";',
      'export { native } from "./native.js";',
      'export { secret } from "./private.js";',
    ].join("\n"));
    writeFileSync(join(pkg, "native.js"), 'import crypto from "crypto"; export const native = () => crypto.randomUUID();');
    writeFileSync(join(pkg, "private.js"), 'import "server-only"; export const secret = () => "private";');
    writeFileSync(join(pkg, "dynamic.js"), 'export const load = () => import("node:fs");');
    writeFileSync(join(pkg, "server.js"), [
      'import { cookies } from "next/headers";',
      'export const session = () => cookies();',
    ].join("\n"));
    const build = (key: string) => {
      writeFileSync(join(folder, file), `"use client";
import { ${key} } from "mixed";
export function Card(){ return <button>{${key === "label" ? key : key + "()"}}</button> }`);
      return openParts({ folder, file, next: true }, "");
    };
    const { page } = await build("label");
    assert.match(page.main, /Browser label/);
    assert.doesNotMatch(page.main, /studio-server:|next\/headers|node:fs/);
    for (const key of ["session", "load", "secret", "native"]) await assert.rejects(build(key), { message: issues.server });

    // Parsing imported .js as JSX must still run the app's server-only checks.
    writeFileSync(join(folder, "Child.js"), '"use server"; export async function Child() { return <span>Private</span> }');
    writeFileSync(join(folder, file), 'import { Child } from "./Child.js";\nexport function Card() { return <Child/> }');
    await assert.rejects(openParts({ folder, file, next: true }, ""), { message: issues.server });

    // Next compiles JSX even when the app's tsconfig keeps it for another tool.
    writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "preserve", allowJs: true }, include: ["**/*.js", "**/*.tsx"] }));
    writeFileSync(join(folder, "Child.js"), 'export function Child() { return <mark>Kept in JavaScript</mark> }');
    const kept = await openParts({ folder, file, next: true }, "");
    assert.match(kept.page.main, /Kept in JavaScript/);
    assert.doesNotMatch(kept.page.main, /<mark>/);
  } finally {
    process.env = env;
    rmSync(folder, { recursive: true, force: true });
  }
  console.log("PASS unused package server branches removed, live server imports refused");
}

/** Sign-in and live data need a key, a provider and a network. A page that uses them opens as a visitor sees it. */
export async function quietPackages(browser: Browser) {
  const env = process.env;
  const folder = mkdtempSync(join(process.cwd(), "build/next-service-"));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const page = await browser.newPage();
  try {
    process.env = { ...env };
    const real = (name: string, exports: Record<string, string>) => {
      put(`node_modules/${name}/package.json`, JSON.stringify({ name, type: "module", sideEffects: false,
        exports: Object.fromEntries(Object.keys(exports).map(key => [key, key === "." ? "./index.js" : key + ".js"])) }));
      for (const [key, code] of Object.entries(exports)) put(`node_modules/${name}/${key === "." ? "index" : key}.js`, code);
    };
    const stop = 'const stop = () => { throw Error("The real service ran"); };\n';
    real("@clerk/nextjs", { ".": stop + 'export { stop as ClerkProvider, stop as useUser, stop as SignIn, stop as SignedIn, stop as SignInButton }; export const shorten = name => name.slice(0, 3);' });
    real("convex", { "./react": stop + "export { stop as ConvexReactClient, stop as useQuery, stop as useMutation, stop as useConvexAuth };",
      "./react-clerk": stop + "export { stop as ConvexProviderWithClerk };" });
    put("app/layout.tsx", `import { ClerkProvider } from "@clerk/nextjs";
import { Data } from "../ui/Data";
export default function Layout({ children }) { return <html><body><ClerkProvider><Data>{children}</Data></ClerkProvider></body></html>; }`);
    put("ui/Data.tsx", `"use client";
import { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { useAuth } from "@clerk/nextjs";
const client = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL);
export const Data = ({ children }) => <ConvexProviderWithClerk client={client} useAuth={useAuth}>{children}</ConvexProviderWithClerk>;`);
    put("app/page.tsx", `"use client";
import { SignIn, SignInButton, SignedIn, shorten, useUser } from "@clerk/nextjs";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
export default function Club() {
  const { isLoaded, user } = useUser();
  const { isAuthenticated } = useConvexAuth();
  const teas = useQuery("teas");
  const add = useMutation("add").withOptimisticUpdate(() => {});
  return <main><h1>{user ? "Hello" : "Join the club"}</h1><SignedIn><b>Members only</b></SignedIn>
    <p>{[isLoaded, isAuthenticated, teas === undefined, shorten("Monday")].join(" ")}</p>
    <SignInButton><button onClick={() => add()}>Come in</button></SignInButton><SignIn /></main>;
}`);
    const { html, doc } = await openComponent({ folder, file: "app/page.tsx", next: true });
    await page.setContent(html);
    await page.getByRole("heading", { name: "Join the club" }).waitFor();
    assert.equal(await page.locator("main > p").innerText(), "true false true Mon");
    assert.equal(await page.getByRole("button").count(), 1, "The app's own button stays the button");
    await page.getByRole("button", { name: "Come in" }).click();
    await page.getByText("Clerk draws its sign-in form here on your site").waitFor();
    assert.equal(await page.getByText("Members only").count(), 0);
    assert(Object.values(doc.parts).every(part => part.file === "app/page.tsx" || /^(?:app\/layout|ui\/Data)\.tsx$/.test(part.file)), "A stand-in is never offered as the app's own code");
  } finally {
    process.env = env;
    await page.close();
    rmSync(folder, { recursive: true, force: true });
  }
  console.log("PASS a page behind sign-in and live data opens signed out, without running either service");
}
