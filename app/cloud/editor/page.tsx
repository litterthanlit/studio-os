import { CanvasBridge } from "./CanvasBridge";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notFound } from "next/navigation";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { hostedEditorEnabled, MAX_LINK_PROPS } from "@/lib/editor/cloud/enabled";
import { CanvasTheme } from "./Opening";
import { Owner } from "./Owner";

export const dynamic = "force-dynamic";
export const metadata = { title: "Component editor", robots: { index: false, follow: false } };

export default async function EditorPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!hostedEditorEnabled() || !isConvexConfigured()) notFound();
  const raw = await searchParams;
  const query = new URLSearchParams();
  for (const [key, limit] of Object.entries({ projectId: 128, designId: 64, file: 260, name: 80, words: 200, props: MAX_LINK_PROPS, fresh: 1, route: 256, canvas: 128, item: 128, screen: 256 })) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > limit) notFound();
    if (value) query.set(key, value);
  }
  if (!query.has("projectId") || (query.has("designId") && !/^[\w-]{8,64}$/.test(query.get("designId")!))) notFound();
  // These are the same styles as the embedded editor. Scope its page-wide
  // selectors here so they never affect another route after client navigation.
  const folder = join(process.cwd(), "prototypes/matter-editor");
  const css = [
    readFileSync(join(folder, "studio.css"), "utf8").replace(/@font-face\s*{[^}]*}/, ""),
    readFileSync(join(folder, "rail.css"), "utf8"),
    readFileSync(join(folder, "code.css"), "utf8"),
    readFileSync(join(folder, "look.css"), "utf8"),
  ].join("\n");
  const editor = <>
    <CanvasBridge />
    <Owner key={query.toString()} query={query.toString()} />
  </>;
  return <>
    <style>{"@scope ([data-component-editor]) {\n" + css + "\n}"}</style>
    {query.has("canvas") ? <CanvasTheme>{editor}</CanvasTheme> : editor}
  </>;
}
