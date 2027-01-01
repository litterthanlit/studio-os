import { traceFailure } from "@/lib/feedback-server";
import type { NextRequest } from "next/server";
import { editorSource, head } from "@/lib/cloud/github";
import { buildHostedComponent } from "@/lib/cloud/runner/editor";
import { editorRoute } from "@/lib/editor/http";

export const maxDuration = 240;

export async function POST(req: NextRequest) {
  return traceFailure(await editorRoute(req, { head, source: editorSource, build: buildHostedComponent }), "editor");
}
