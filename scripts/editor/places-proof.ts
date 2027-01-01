/** Where a shared component is used, and how one use is changed without the others. From code alone. */
import assert from "node:assert/strict";
import { afterWrite, newDoc, NO_LOOK, type EditorDoc, type Look } from "../../lib/editor/document";
import { applyEdits } from "../../lib/cloud/edits";
import { takesLook } from "../../lib/editor/source/accept";
import { placesIn, readable, type Sources } from "../../lib/editor/source/places";
import { designPart, readFile } from "../../lib/editor/source/read";
import { pageFor, pageRoute, savedRoute } from "../../lib/editor/cloud/pages";
import { rootOf } from "../../lib/editor/source/root";
import { changeFor, hashOf } from "../../lib/editor/source/write";

const TAILWIND: Look = { tailwind: true, v4: true, step: 4, radii: { lg: 8 }, classes: { "rounded-lg": { base: ["border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius"] } } };
function docOf(files: Sources, open: string[], edits: EditorDoc["variants"][0]["edits"], look = TAILWIND) {
  const parts = Object.fromEntries(open.filter((f) => !f.endsWith(".css")).flatMap((f) => readFile(files[f], f).parts).map((p) => [p.id, { name: p.name, tag: p.tag, file: p.file, line: p.line, parent: p.parent }]));
  const doc = newDoc({ repo: null, commit: null, root: "", entry: { file: open[0], name: "default" }, files: Object.fromEntries(open.map((f) => [f, hashOf(files[f])])), look }, parts);
  return { ...doc, variants: [{ ...doc.variants[0], edits }] };
}
function kept(files: Sources, open: string[], edits: EditorDoc["variants"][0]["edits"], look = TAILWIND) {
  const change = changeFor(docOf(files, open, edits, look), files, [], placesIn(files));
  assert.ok(change.ok, change.ok ? "" : change.why);
  const paths = [...new Set(change.edits.map((e) => e.path))];
  const after = paths.length ? applyEdits(Object.fromEntries(paths.map((p) => [p, Buffer.from(files[p])])), { rootPath: "", paths }, change.edits) : {};
  return { change, after: Object.fromEntries(Object.entries(after).map(([p, b]) => [p, Buffer.from(b).toString("utf8")])) };
}

/* Every way an app names a component */

const page = (body: string, imports = `import Button from "@/ui/Button";`) => `${imports}\nexport default function Page() { return <main>${body}</main>; }\n`;
const app: Sources = {
  "tsconfig.json": `{ // the app's names\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] }, } }`,
  "src/ui/Button.tsx": `export default function Button({ children }: { children: string }) { return <button className="rounded-lg">{children}</button>; }`,
  "src/ui/index.ts": `export { default as Action } from "./Button";\nexport * from "./Badge";`,
  "src/ui/Badge.tsx": `export const Badge = () => <span>New</span>;`,
  "src/ui/Form.tsx": `"use client";\nimport { Action } from ".";\nexport function Form() { return <form><Action>Send</Action></form>; }`,
  "src/ui/Row.tsx": `import Button from "./Button";\nexport function Row({ order }: { order: { id: string } }) { return <li><Button>{order.id}</Button></li>; }`,
  "src/app/page.tsx": page(`<h1>Hello</h1>`, ""),
  "src/app/(shop)/checkout/page.tsx": page(`<Button>Pay</Button>`),
  "src/app/(shop)/basket/page.tsx": page(`<Lazy />`, `import dynamic from "next/dynamic";\nconst Lazy = dynamic(() => import("@/ui/Form").then((m) => m.Form));`),
  "src/app/account/page.tsx": `import { Form } from "@/ui/Form";\nexport default async function Account() { await fetch("/me"); return <Form />; }`,
  "src/app/orders/[id]/page.tsx": `import Button from "@/ui/Button";\nexport default function Order({ params }: { params: { id: string } }) { return <Button>{params.id}</Button>; }`,
  "src/app/list/page.tsx": `import { cookies } from "next/headers";\nimport { Row } from "@/ui/Row";\nexport default function List() { cookies(); return <Row order={{ id: "1" }} />; }`,
  "src/app/about/layout.tsx": `import Button from "@/ui/Button";\nexport default function Layout({ children }) { return <div><Button>Back</Button>{children}</div>; }`,
  "src/app/about/page.tsx": page(`<p>Us</p>`, ""),
  "src/app/help/page.tsx": page(`<Kit.Action>Help</Kit.Action>`, `import * as Kit from "@/ui";`),
};
assert.deepEqual(["a.tsx", "a.test.tsx", "a.stories.jsx", "a.d.ts", "a.css", "tsconfig.json"].filter(readable), ["a.tsx", "tsconfig.json"]);
const at = { file: "src/app/(shop)/checkout/page.tsx", name: "default" };
const reach = placesIn(app).reachOf(["src/ui/Button.tsx#Button.button.1"], at);
const byRoute = new Map(reach.places.map((p) => [p.route ?? p.title, p]));
assert.deepEqual(reach.of, ["Button"]);
assert.ok(!byRoute.has("/checkout"), "The screen that is open isn't somewhere else");
assert.deepEqual(reach.clear.map((c) => c.route), ["/"], "About inherits a layout that uses Button");
assert.deepEqual([...byRoute.keys()].sort(), ["/about", "/account", "/basket", "/help", "/list", "/orders/[id]", "Layout in src/app/about"].sort());
assert.equal(byRoute.get("/basket")!.draw?.file, "src/app/(shop)/basket/page.tsx", "Found through a lazy import and an index file");
assert.equal(byRoute.get("/help")!.draw?.file, "src/app/help/page.tsx", "Found through a namespace");
assert.deepEqual(byRoute.get("/account")!.draw, { file: "src/ui/Form.tsx", name: "Form", title: "Form", because: "It loads its data on a server, which Studio doesn’t run here." });
assert.match(byRoute.get("/orders/[id]")!.why!, /real address, such as \/orders\/\[id\]/);
assert.match(byRoute.get("/list")!.why!, /server/);
assert.match(byRoute.get("Layout in src/app/about")!.why!, /wraps other screens/);
assert.equal(byRoute.get("/about")!.draw, undefined);
assert.match(byRoute.get("/about")!.why!, /src\/app\/about\/layout\.tsx/);
assert.equal(byRoute.get("/basket")!.uses[0].name, "Action “Send”");

// Parent folders determine inheritance, including route groups. A sibling with the same prefix is unrelated.
const nested = placesIn({
  ...app,
  "src/app/about/(company)/team/page.tsx": page("<p>Team</p>", ""),
  "src/app/about-us/page.tsx": page("<p>Story</p>", ""),
  "src/app/about/news/page.tsx": page("<Button>Subscribe</Button>"),
}).reachOf(["src/ui/Button.tsx#Button.button.1"], at);
assert.deepEqual(nested.clear.map((c) => c.route), ["/", "/about-us"]);
assert.match(nested.places.find((p) => p.route === "/about/team")!.why!, /layout/);
assert.equal(nested.places.filter((p) => p.route === "/about/news").length, 1, "A screen that also draws Button is listed once");

// Where a page is drawn inside its layouts, a change to one is shown on every page it holds.
const shell = {
  "src/ui/Header.tsx": `export default function Header() { return <header>Shop</header>; }`,
  "src/ui/Hero.tsx": `export default function Hero() { return <h1>Spring</h1>; }`,
  "src/app/layout.tsx": `import Header from "../ui/Header";\nexport default function Layout({ children }) { return <html><body><Header />{children}</body></html>; }`,
  "src/app/page.tsx": `import Hero from "../ui/Hero";\nexport default function Home() { return <Hero />; }`,
  "src/app/menu/page.tsx": `export default function Menu() { return <p>Tea</p>; }`,
  "src/app/orders/page.tsx": `export default async function Orders() { return <p>Orders</p>; }`,
};
const homePage = { file: "src/app/page.tsx", name: "default" };
const everyPage = placesIn(shell, true).reachOf(["src/ui/Hero.tsx#Hero.h1.1", "src/ui/Header.tsx#Header.header.1"], homePage);
assert.deepEqual(everyPage.clear, [], "Every page has the header");
assert.deepEqual(everyPage.places.map((p) => [p.title, p.draw?.file]), [["Menu", "src/app/menu/page.tsx"], ["Orders", undefined]]);
assert.deepEqual(everyPage.of, ["Header"], "The hero stays on Home");
const twice = placesIn({ ...shell, "src/app/menu/page.tsx": `import Header from "../../ui/Header";\nexport default function Menu() { return <main><Header /></main>; }` }, true)
  .reachOf(["src/ui/Header.tsx#Header.header.1"], homePage);
assert.deepEqual(twice.places.find((p) => p.title === "Menu")!.uses.map((use) => use.file), ["src/app/menu/page.tsx", "src/app/layout.tsx"], "Its own use and the one its layout brings");
const waiting = placesIn({ ...shell, "src/app/layout.tsx": shell["src/app/layout.tsx"].replace("default function", "default async function") }, true)
  .reachOf(["src/ui/Header.tsx#Header.header.1"], homePage);
assert(waiting.places.every((p) => !p.draw), "A layout that isn't drawn can't be compared");

// Named slots and the main page share an address, even when only one draws Button.
const parallel = {
  "tsconfig.json": app["tsconfig.json"],
  "src/ui/Button.tsx": app["src/ui/Button.tsx"],
  "src/app/shop/layout.tsx": `export default function Layout({ children, side }) { return <>{children}{side}</>; }`,
  "src/app/shop/page.tsx": page("<p>Shop</p>", ""),
  "src/app/shop/@side/page.tsx": page("<Button>Basket</Button>"),
  "src/app/shop/orders/page.tsx": page("<Button>Track</Button>"),
  "src/app/shop/@side/orders/page.tsx": page("<p>Help</p>", ""),
  "src/app/shop/returns/page.tsx": page("<p>Returns</p>", ""),
  "src/app/shop/@side/returns/page.tsx": page("<p>Policy</p>", ""),
  "src/app/shops/page.tsx": page("<p>Locations</p>", ""),
};
const slots = placesIn(parallel).reachOf(["src/ui/Button.tsx#Button.button.1"]);
assert.deepEqual(slots.places.map((p) => p.route).sort(), ["/shop", "/shop/orders"]);
assert.deepEqual(slots.clear.map((c) => c.route), ["/shop/returns", "/shops"], "Only routes with no affected slot are clear");
const slotLayout = placesIn({
  ...parallel,
  "src/app/shop/@side/page.tsx": page("<p>Basket</p>", ""),
  "src/app/shop/@side/layout.tsx": app["src/app/about/layout.tsx"],
}).reachOf(["src/ui/Button.tsx#Button.button.1"]);
assert.match(slotLayout.places.find((p) => p.route === "/shop")!.why!, /@side\/layout/);
assert.deepEqual(slotLayout.clear.map((c) => c.route), ["/shops"]);

// Several entry files can re-export the same component. Follow its uses but keep each route distinct.
const reexported = placesIn({
  "Button.jsx": `export default function Button() { return <button>Back</button>; }`,
  "Shell.jsx": `import Button from "./Button"; export default function Shell({ children }) { return <main><Button />{children}</main>; }`,
  "app/about/layout.jsx": `export { default } from "../../Shell";`,
  "app/about/page.jsx": page("<p>Us</p>", ""),
  "app/help/page.jsx": `export { default } from "../../Shell";`,
  "app/help/[id]/page.jsx": `export { default } from "../../../Shell";`,
  "app/page.jsx": page("<p>Home</p>", ""),
}).reachOf(["Button.jsx#Button.button.1"]);
assert.deepEqual(reexported.clear.map((c) => c.route), ["/"], "Re-exported layouts and pages count too");
assert.match(reexported.places.find((p) => p.route === "/about")!.why!, /app\/about\/layout\.jsx/);
assert.equal(reexported.places.find((p) => p.route === "/help")!.draw?.file, "app/help/page.jsx");
assert.match(reexported.places.find((p) => p.route === "/help/[id]")!.why!, /real address/);
assert.equal(new Set(reexported.places.map((p) => p.id)).size, 4, "Each entry has a distinct identity");

for (const frame of ["src/app/layout.tsx", "src/app/template.tsx", "src/pages/_app.tsx", "src/pages/_document.tsx"]) {
  const wrapped = placesIn({
    "tsconfig.json": app["tsconfig.json"],
    "src/ui/Button.tsx": app["src/ui/Button.tsx"],
    [frame]: app["src/app/about/layout.tsx"],
    "src/app/page.tsx": app["src/app/page.tsx"],
    "src/pages/legacy.tsx": page("<p>Legacy</p>", ""),
  }).reachOf(["src/ui/Button.tsx#Button.button.1"]);
  assert.deepEqual(wrapped.clear.map((c) => c.route), [frame.startsWith("src/app/") ? "/legacy" : "/"], frame);
}

// A screen's own element is only in that screen, and every other screen is named as clear of it.
const own = placesIn(app).reachOf(["src/app/(shop)/checkout/page.tsx#Page.main.1"], at);
assert.deepEqual(own.places, []);
assert.equal(own.clear.length, 7);

// An app without screens as files: the nearest thing that draws by itself, in each place.
const vite: Sources = {
  "src/Button.jsx": app["src/ui/Button.tsx"].replace(": { children: string }", ""),
  "src/Card.jsx": `import Button from "./Button";\nexport default function Card({ item }) { return <div>{item.name}<Button>Buy</Button></div>; }`,
  "src/Shop.jsx": `import Card from "./Card";\nexport default function Shop() { return <Card item={{ name: "Tea" }} />; }`,
  "src/Login.jsx": `import Button from "./Button";\nexport const Login = () => <Button>Log in</Button>;`,
  "src/Plain.jsx": `import Button from "./Button";\nconst Fancy = wrap(Button);\nexport default function Plain() { return <Fancy />; }`,
  "src/App.jsx": `import Shop from "./Shop";\nimport { Login } from "./Login";\nexport default function App() { return location.hash ? <Login /> : <Shop />; }`,
  "src/main.jsx": `import App from "./App";\nrender(<App />);`,
};
assert.deepEqual(placesIn(vite).reachOf(["src/Button.jsx#Button.button.1"]).places.map((p) => p.draw?.file), ["src/Login.jsx", "src/Plain.jsx", "src/Shop.jsx"]);
// Code that can't be read is left out, and the rest is still found.
assert.equal(placesIn({ ...vite, "src/Broken.jsx": `import Button from "./Button";\nexport default function (` }).reachOf(["src/Button.jsx#Button.button.1"]).places.length, 3);

/* Only here */

const button = (code: string) => ({ "app/checkout/page.jsx": `import Button from "../../Button";\nexport default function Checkout() { return <main><Button>Pay</Button></main>; }\n`, "app/signup/page.jsx": `import Button from "../../Button";\nexport default function Signup() { return <main><Button>Join</Button></main>; }\n`, "Button.jsx": code });
const use = "app/checkout/page.jsx#Checkout.Button.1", root = "Button.jsx#Button.button.1";
const files = button(`export default function Button({ children, confirmation }) {\n  return <button className="rounded-lg">{children}</button>;\n}\n`);
const opened = ["app/checkout/page.jsx", "Button.jsx"];
const here = kept(files, opened, { [use]: { style: { borderRadius: 16 } } });
assert.deepEqual(here.change.unresolved, []);
assert.equal(here.after["Button.jsx"], files["Button.jsx"].replace("confirmation }", "confirmation, style }").replace(`"rounded-lg"`, `"rounded-lg" style={style}`));
assert.equal(here.after["app/checkout/page.jsx"], files["app/checkout/page.jsx"].replace("<Button>", "<Button style={{ borderRadius: 16 }}>"));
assert.deepEqual(Object.keys(here.after).sort(), ["Button.jsx", "app/checkout/page.jsx"]);
// Loading a parent that renders Button doesn't give the importer access to Button's props.
for (const importer of [
  `export const load = () => import("./app/checkout/page");`,
  `export const load = () => import(/* webpackChunkName: "checkout" */ "./app/checkout/page");`,
  'export const load = () => import(`./app/checkout/page`);',
  `import * as Pages from "./app/checkout/page"; export const Screen = Pages.default;`,
  `export const load = () => import("./kit");`,
]) {
  const project = { ...files, "kit.js": `export * from "./Button"; export const label = "Pay";`, "App.jsx": importer };
  const allowed = kept(project, opened, { [use]: { style: { borderRadius: 16 } } });
  assert.deepEqual(allowed.after, here.after, importer);
}
// A caller that can get Button itself, including through a renamed export, could pass it a style.
for (const importer of [
  `export const load = () => import("./Button");`,
  `export async function render() { const { default: Button } = await import(/* webpackChunkName: "button" */ "./Button"); return createElement(Button, { style: { color: "red" } }); }`,
  'export async function render() { const { default: Button } = await import(`./Button`); return createElement(Button, { style: { color: "red" } }); }',
  `export const load = () => import("./actions");`,
  `export const load = () => import("./namespace");`,
  `import * as Actions from "./actions"; export const render = () => createElement(Actions.Pay, { style });`,
  `import * as Kit from "./kit"; export const render = () => createElement(Kit.Pay, { style });`,
]) {
  const project = {
    ...files,
    "actions.js": `export { default as Pay } from "./Button";`,
    "kit.js": `export * from "./actions";`,
    "namespace.js": `export * as Actions from "./actions";`,
    "App.jsx": importer,
  };
  const refused = kept(project, opened, { [use]: { style: { borderRadius: 16 } } });
  assert.deepEqual(refused.change.edits, [], importer);
  assert.equal(refused.change.unresolved[0].part, use);
}
// Follow each exported namespace in a JSX tag. Pay and Help come from the same namespace.
const kit = {
  ...files,
  "Help.jsx": `export default function Help() { return <aside />; }`,
  "actions.js": `export { default as Pay } from "./Button"; export { default as Help } from "./Help";`,
  "namespace.js": `export * as Actions from "./actions";`,
};
for (const [imports, tag] of [
  [`import * as Kit from "../../namespace";`, "Kit.Actions"],
  [`import { Actions } from "../../namespace";`, "Actions"],
  [`import * as Kit from "../../barrel";`, "Kit.Actions"],
]) {
  const withSignup = (body: string) => kept({
    ...kit,
    "barrel.js": `export * from "./namespace";`,
    "app/signup/page.jsx": `${imports} export default function Signup(props) { return ${body}; }`,
  }, opened, { [use]: { style: { borderRadius: 16 } } });
  for (const props of [`style={{ color: "red" }}`, "{...props}"]) {
    const unsafe = `<${tag}.Pay ${props} />`;
    const refused = withSignup(unsafe);
    assert.deepEqual(refused.change.edits, [], unsafe);
    assert.equal(refused.change.unresolved[0].part, use);
    const safe = `<${tag}.Help ${props} />`;
    assert.deepEqual(withSignup(safe).after, here.after, safe);
  }
}
const defaultButton = kept({
  ...kit,
  "actions.js": `import Button from "./Button"; export default Button;`,
  "app/signup/page.jsx": page(`<Kit.Actions.default style={{ color: "red" }} />`, `import * as Kit from "../../namespace";`),
}, opened, { [use]: { style: { borderRadius: 16 } } });
assert.deepEqual(defaultButton.change.edits, [], "An imported Button exported as default can still receive a style");
// Signup isn't open. A style it already passes must not start working when checkout changes.
const styledSignup = files["app/signup/page.jsx"].replace("<Button>", `<Button style={{ color: "red" }}>`);
for (const signup of [
  styledSignup,
  styledSignup.replace('import Button from "../../Button";', 'const Button = require("../../Button").default;'),
  files["app/signup/page.jsx"].replace("<Button>", "<Button {...props}>"),
  files["app/signup/page.jsx"].replace("<Button>Join</Button>", `{createElement(Button, { style: { color: "red" } }, "Join")}`),
]) {
  const other = { ...files, "app/signup/page.jsx": signup };
  const refused = kept(other, opened, { [use]: { style: { borderRadius: 16 } } });
  assert.deepEqual(refused.change.edits, [], `Checkout must not activate an ignored style in ${signup}`);
  assert.equal(refused.change.notes.length, 0);
  assert.equal(refused.change.unresolved[0].part, use);
  assert.match(refused.change.unresolved[0].why, /style/);
}
// Vite can import the same component by a relative path, from the project root or through a configured alias.
for (const spec of ["/src/Button", "/src/Button.jsx", "/ui/Button"]) {
  const project = {
    "jsconfig.json": JSON.stringify({ compilerOptions: { paths: { "/ui/*": ["./src/*"] } } }),
    "src/Button.jsx": files["Button.jsx"],
    "ui/Button.jsx": `export default function Unrelated() { return <span />; }`,
    "src/pages/checkout.jsx": files["app/checkout/page.jsx"].replace("../../Button", "../Button"),
    "src/pages/signup.jsx": styledSignup.replace("../../Button", spec),
  };
  const checkout = "src/pages/checkout.jsx#Checkout.Button.1";
  const refused = kept(project, ["src/pages/checkout.jsx", "src/Button.jsx"], { [checkout]: { style: { borderRadius: 16 } } });
  assert.deepEqual(refused.change.edits, [], `Signup already supplies a style through ${spec}`);
  assert.equal(refused.change.notes.length, 0);
  assert.equal(refused.change.unresolved[0].part, checkout);
}
// A component that already forwards styles needs no shared change.
const forwarding = { ...files, "app/signup/page.jsx": styledSignup, "Button.jsx": here.after["Button.jsx"] };
assert.deepEqual(Object.keys(kept(forwarding, opened, { [use]: { style: { borderRadius: 16 } } }).after), ["app/checkout/page.jsx"]);
// Both at once, where the shared one is a style too.
const both = kept(files, opened, { [use]: { style: { borderRadius: 16 } }, [root]: { style: { borderRadius: 4 } } }, NO_LOOK);
assert.match(both.after["Button.jsx"], /className="rounded-lg" style=\{\{ borderRadius: 4, \.\.\.style \}\}>/);
// Hover can't be said in a style, so it is refused in words.
const hover = kept(files, opened, { [use]: { style: { states: { hover: { background: "#FF0000" } } } } });
assert.equal(hover.change.edits.length, 0);
assert.match(hover.change.unresolved[0].why, /one place yet/);

const door = (code: string, file = "Button.jsx", name = "Button") => {
  const it = takesLook(code, file, name);
  if (!it.door) return it.why ?? (it.style ? "takes it" : "");
  const { root: r, puts, as } = it.door;
  const all = [...puts, r.inline.how === "object" ? { start: r.inline.at, end: r.inline.at, text: `, ...${as}` } : { start: r.at, end: r.at, text: ` style={${as}}` }].sort((a, b) => b.start - a.start || b.end - a.end);
  return all.reduce((text, p) => text.slice(0, p.start) + p.text + text.slice(p.end), code);
};
for (const [code, expected, file] of [
  [`function Button() { return <b>x</b>; }`, `function Button({ style }) { return <b style={style}>x</b>; }`],
  [`const Button = (props) => <b>{props.children}</b>;`, `const Button = (props) => <b style={props.style}>{props.children}</b>;`],
  [`const Button = memo(function Button({ a, ...rest }) { return <b title={rest.t} style={{ color: "red" }}>{a}</b>; });`, `const Button = memo(function Button({ a, style, ...rest }) { return <b title={rest.t} style={{ color: "red", ...style }}>{a}</b>; });`],
  [`const style = 1;\nfunction Button({ a }) { return <b>{style}</b>; }`, `const style = 1;\nfunction Button({ a, style: styleHere }) { return <b style={styleHere}>{style}</b>; }`],
  [`function Button({ a }: Props) { return <b>{a}</b>; }`, `function Button({ a, style }: Props & { style?: import("react").CSSProperties }) { return <b style={style}>{a}</b>; }`, "Button.tsx"],
  [`function Button({ a }: A | B) { return <b>{a}</b>; }`, `function Button({ a, style }: (A | B) & { style?: import("react").CSSProperties }) { return <b style={style}>{a}</b>; }`, "Button.tsx"],
  [`function Button({ a, ...rest }) { return <b {...rest}>{a}</b>; }`, "takes it"],
  [`function Button(props) { return <b style={{ ...props.style }} />; }`, "takes it"],
  [`function Button({ a }) { return a ? <b /> : <i />; }`, "It draws different things at different times."],
  [`function Button({ a }) { return <><b /><i /></>; }`, "It draws several things side by side."],
  [`function Button({ a }) { return <Card />; }`, "It is built on another component."],
  [`function Button({ a }) { return <b style={look(a)} />; }`, "Its own style is worked out while the app runs."],
  [`function Button({ style }) { return <Card><b style={style} /></Card>; }`, "It is built on another component."],
  [`const Button: FC<Props> = ({ a }) => <b>{a}</b>;`, "Its types are written somewhere Studio doesn’t change.", "Button.tsx"],
] as [string, string, string?][]) assert.equal(door(code, file), expected);
assert.equal(takesLook(`function Button({ className }) { return <b className={cn("a", className)} />; }`, "Button.jsx", "Button").className, true);
// One that takes classes keeps doing it that way.
const classy = kept(button(`export default function Button({ children, className }) {\n  return <button className={cn("rounded-lg", className)}>{children}</button>;\n}\n`), opened, { [use]: { style: { borderRadius: 8 } } });
assert.deepEqual(Object.keys(classy.after), ["app/checkout/page.jsx"]);
assert.match(classy.after["app/checkout/page.jsx"], /<Button className="rounded-lg">/);

/* A rule two files share */

const sheets = { "a.module.css": ".box { padding: 4px; }\n", "A.jsx": `import s from "./a.module.css";\nexport default function A() { return <div className={s.box}>A</div>; }\n`, "B.jsx": `import s from "./a.module.css";\nexport default function B() { return <div className={s.box}>B</div>; }\n` };
const padded = { "A.jsx#A.div.1": { style: { padding: { top: 8, right: 8, bottom: 8, left: 8 } } } };
assert.deepEqual(Object.keys(kept(sheets, ["A.jsx", "a.module.css"], padded, NO_LOOK).after), ["A.jsx"], "The other file keeps its look");
const alone = { "a.module.css": sheets["a.module.css"], "A.jsx": sheets["A.jsx"] };
assert.deepEqual(Object.keys(kept(alone, ["A.jsx", "a.module.css"], padded, NO_LOOK).after), ["a.module.css"]);

// A CSS Module can supply all the classes in a Tailwind app. With nowhere
// to add a token, a successful text change must not consume any state edits.
const buy = { ...alone, "A.jsx": alone["A.jsx"].replaceAll("div", "button").replace(">A<", ">Buy<") };
const buyPart = readFile(buy["A.jsx"], "A.jsx").parts[0];
const states = { hover: { opacity: 0.6 }, active: { background: "#DCEACD" }, focus: { opacity: 0.9 } };
const edits = { [buyPart.id]: { text: "Order", style: { states } } };
const order = kept(buy, Object.keys(buy), edits);
assert.equal(order.after["A.jsx"], buy["A.jsx"].replace("Buy", "Order"));
assert.deepEqual(order.change.unresolved.map(u => u.field).sort(), ["background-color on active", "opacity on focus", "opacity on hover"]);
const reviewed = docOf(buy, Object.keys(buy), edits);
assert.deepEqual(afterWrite(reviewed, reviewed, order.change.unresolved.map(u => ({ part: u.part, property: u.field })))
  .variants[0].edits[buyPart.id], { style: { states } });
assert.equal(designPart(buyPart, true).made, true, "Warn before changing the state");
assert(!designPart(buyPart, false).made, "A plain CSS Module still has its own editable rule");
const mixedClasses = { ...buy, "A.jsx": buy["A.jsx"].replace("s.box", 'cn(s.box, "inline")') };
const mixedOrder = kept(mixedClasses, Object.keys(mixedClasses), edits);
assert(!designPart(readFile(mixedClasses["A.jsx"], "A.jsx").parts[0], true).made);
assert.deepEqual(mixedOrder.change.unresolved, []);
for (const token of ["hover:opacity-60", "focus-visible:opacity-90", "active:bg-[#DCEACD]"])
  assert(mixedOrder.after["A.jsx"].includes(token), mixedOrder.after["A.jsx"]);

// Spaces between computed classes are separators. A utility must never
// become part of a name the app builds at runtime.
for (const expression of [
  '`${s.box} ${s.active}`', 's.box + " " + s.active',
  '`card-${size}`', '`${size}-card`', '"card-" + size', 'size + "-card"',
]) {
  const project = { ...buy, "A.jsx": buy["A.jsx"].replace("s.box", expression) };
  const next = kept(project, Object.keys(project), edits);
  assert.equal(next.after["A.jsx"], project["A.jsx"].replace("Buy", "Order"), expression);
  assert.deepEqual(next.change.unresolved, order.change.unresolved, expression);
  assert(designPart(readFile(project["A.jsx"], "A.jsx").parts[0], true).made);
}
for (const expression of ['`${s.box} inline ${s.active}`', 's.box + " inline " + s.active', '""']) {
  const project = { ...buy, "A.jsx": buy["A.jsx"].replace("s.box", expression) };
  const next = kept(project, Object.keys(project), edits);
  assert(!next.change.unresolved.length && next.after["A.jsx"].includes("hover:opacity-60"), expression);
  assert(!designPart(readFile(project["A.jsx"], "A.jsx").parts[0], true).made);
}

// The pricing cards use the background shorthand for a single color.
// Check the actual applied code, including the order of overlapping JSX properties.
const fill = { "A.jsx#A.div.1": { style: { background: "#DCEACD" } } };
const paint = (style: string) => `export default function A() { return <div style={{ ${style} }}>Plan</div>; }\n`;
const painted = (style: string) => kept({ "A.jsx": paint(style) }, ["A.jsx"], fill, NO_LOOK);
const originalFill = 'background: "#fffdf8"';
const newFill = 'background: "#DCEACD"';
const image = 'background: "linear-gradient(white, black)"';
const oldColor = 'backgroundColor: "#aaa"';
const color = 'backgroundColor: "#DCEACD"';
const corner = 'borderTopLeftRadius: 4';
const rounded = kept({ "A.jsx": paint(corner) }, ["A.jsx"], { "A.jsx#A.div.1": { style: { borderRadius: 16 } } }, NO_LOOK);
assert.equal(rounded.after["A.jsx"], paint("borderRadius: 16"), "Corners changes all four corners with a single declaration");
for (const value of ["var(--hero)", "center", "inherit", "linear-gradient(white, black)", "var(--tile) !important", "#fffdf8"]) {
  const before = `.box { background: ${value}; }\n`;
  const files = { ...alone, "a.module.css": before };
  const sheet = kept(files, Object.keys(files), fill, NO_LOOK).after["a.module.css"];
  if (value === "#fffdf8") assert.equal(sheet, before.replace(value, "#DCEACD"));
  else {
    assert(sheet.includes("background: " + value + ";"), "A Fill edit cannot discard an image or reset unrelated styles");
    assert(sheet.includes("background-color: #DCEACD" + (value.endsWith("!important") ? " !important;" : ";")));
  }
}
const hiddenColor = painted(oldColor + ", " + image);
assert.equal(hiddenColor.change.edits.length, 0, "Never append a second backgroundColor key behind a shorthand");
assert.equal(hiddenColor.change.unresolved[0].field, "background-color");
for (const [before, after] of [
  [originalFill + ", padding: 36", newFill + ", padding: 36"],
  ['background: "rgb(0 0 0 / 80%)"', newFill],
  [image, image + ", " + color],
  [image + ", " + oldColor, image + ", " + color],
  [oldColor + ", " + originalFill, oldColor + ", " + newFill],
  ['background: "var(--hero)"', 'background: "var(--hero)", ' + color],
]) assert.equal(painted(before).after["A.jsx"], paint(after), before);

// The page that draws a path is the one the router would choose, in any order.
const routes = ["/[...all]", "/[slug]/edit", "/posts/[id]", "/posts/new", "/docs/[[...rest]]", "/docs/[page]", "/shop/[...all]", "/shop/[kind]/[id]"].map((route) => ({ route }));
for (const [path, route] of Object.entries({ "/posts/edit": "/posts/[id]", "/posts/new": "/posts/new", "/about/edit": "/[slug]/edit", "/docs": "/docs/[[...rest]]", "/docs/a": "/docs/[page]", "/docs/a/b": "/docs/[[...rest]]", "/shop/tea/1": "/shop/[kind]/[id]", "/shop/tea": "/shop/[...all]", "/x/y/z": "/[...all]" }))
  for (const all of [routes, routes.toReversed()]) assert.equal(pageFor(all, path)?.route, route, path);

for (const [line, name] of [['import App from "./App"', "default"], ['import { App } from "./App"', "App"], ['import App from "@/App"', "default"], ['import { Main as App, x } from "./App"', "Main"]]) {
  const app: Record<string, string> = { "index.html": '<script type="module" src="/src/main.tsx"></script>', "src/main.tsx": `${line};\nrender(<Theme><App /></Theme>);`, "src/App.tsx": "code" };
  assert.deepEqual(rootOf(file => app[file]), { file: "src/App.tsx", name, main: "src/main.tsx", props: {}, around: [{ local: "Theme", props: {} }] });
}
for (const drawn of ['<App theme="dark" />', "<App></App>", "<StrictMode>\n<App {...first} />\n</StrictMode>", "<Shell nav={<Logo />}><App /></Shell>"]) {
  const app: Record<string, string> = { "index.html": '<script type="module" src="/src/main.jsx"></script>', "src/main.jsx": `import { StrictMode } from "react";\nimport { Shell } from "./Shell";\nimport App from "./App";\nimport Logo from "./Logo";\nrender(${drawn});`, "src/App.jsx": "code", "src/Shell.jsx": "code", "src/Logo.jsx": "code" };
  assert.equal(rootOf(file => app[file])?.file, "src/App.jsx", drawn);
}
for (const scripts of ['<script type="module" src="./src/main.jsx"></script>', '<script type="module" src="src/main.jsx"></script>',
  '<script src="https://stats.example/a.js"></script>\n<script type="module" src="/src/main.jsx"></script>']) {
  const app: Record<string, string> = { "index.html": scripts, "src/main.jsx": 'import App from "./App";\nrender(<App />);', "src/App.jsx": "export default function App() {}" };
  const at = rootOf(file => app[file]);
  assert.deepEqual([at?.file, at?.main], ["src/App.jsx", "src/main.jsx"], scripts);
}
// What holds the screen is found on the way to it, not at the first place its name appears.
{
  const app: Record<string, string> = { "index.html": '<script type="module" src="/src/main.jsx"></script>', "src/main.jsx": 'import App from "./App";\nimport { Theme } from "./Theme";\nconst app = <App />;\nfunction Root() { return <Theme mode="dark">{app}</Theme>; }\ncreateRoot(el).render(<StrictMode><Root /></StrictMode>);', "src/App.jsx": "code", "src/Theme.jsx": "code" };
  assert.deepEqual(rootOf(file => app[file])?.around, [{ local: "StrictMode", props: {} }, { local: "Theme", props: { mode: "dark" } }]);
}
// An index file that passes the screen on is not the screen.
for (const [passes, name] of [['export { default as App } from "../App";', "default"], ['export * from "./more";\nexport * from "../App";', "App"], ['import Main from "../App";\nexport { Main as App };', "default"], ['export { Main as App } from "./more";', "App"], ["export function App() {}", "App"]]) {
  const app: Record<string, string> = { "index.html": '<script type="module" src="/src/main.tsx"></script>', "src/main.tsx": 'import { App } from "./screens";\nrender(<App />);', "src/screens/index.ts": passes,
    "src/screens/more.ts": 'export const other = 1;\nexport { App as Main } from "../App";', "src/App.tsx": "export function App() {}\nexport default App;" };
  const at = rootOf(file => app[file]);
  assert.deepEqual([at?.file, at?.name], [passes.includes("from") ? "src/App.tsx" : "src/screens/index.ts", name], passes);
}
// Only what the file puts on the page counts, however it gets there.
for (const mount of ["createRoot(el).render(<App />)", "const app = <App />;\nReactDOM.render(app, el)", "function Root() { return <App />; }\nhydrateRoot(el, <Root />)", "const router = make([{ path: '/', element: <App /> }]);\ncreateRoot(el).render(<RouterProvider router={router} />)"]) {
  const app: Record<string, string> = { "index.html": '<script type="module" src="/src/main.jsx"></script>', "src/main.jsx": `import Loading from "./Loading";\nimport App from "./App";\nconst loading = <Loading />;\n${mount};`, "src/App.jsx": "code", "src/Loading.jsx": "code" };
  assert.equal(rootOf(file => app[file])?.file, "src/App.jsx", mount);
}
assert.deepEqual(["pages/index.tsx", "pages/docs/page.tsx", "src/pages/docs/index.js", "app/page.tsx", "src/app/(shop)/docs/page.tsx", "app/docs/layout.tsx"].map(pageRoute),
  ["/", "/docs/page", "/docs", "/", "/docs", undefined], "Only the App Router calls a file page");
assert.deepEqual([{ file: "app/docs/page.tsx", name: "default" }, { file: "app/docs/page.tsx", name: "Contents" }, { file: "src/App.jsx", name: "App", route: "/" }].map(savedRoute),
  ["/docs", undefined, "/"], "Work on a part of a page isn't the page");
console.log("Places, only here and shared rules passed");
