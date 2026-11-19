import { UnifiedCanvasPage } from "@/app/canvas-v1/canvas-client";
import { buildCanvasUrl, parseCanvasTarget } from "@/lib/agent/canvas-url";
import { redirect } from "next/navigation";

export const metadata = {
  title: "Canvas — Studio OS",
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ project?: string; step?: string; item?: string; node?: string }>;
}) {
  const params = await Promise.resolve(searchParams);
  if (!params.project) {
    redirect("/home");
  }

  const target = parseCanvasTarget(params);

  // V3: If URL has legacy `step` param, redirect once to clean URL without it
  if (params.step) {
    const clean = new URL(
      buildCanvasUrl({
        origin: "http://localhost",
        projectSlug: params.project,
        ...target,
      }),
    );
    redirect(`${clean.pathname}${clean.search}`);
  }

  return <UnifiedCanvasPage projectId={params.project} focusTarget={target} />;
}
