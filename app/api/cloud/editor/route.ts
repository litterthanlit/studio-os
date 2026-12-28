import type { NextRequest } from "next/server";
import { head, source } from "@/lib/cloud/github";
import { buildHostedComponent } from "@/lib/cloud/runner/editor";
import { editorRoute } from "@/lib/editor/http";

export const maxDuration = 240;

export async function POST(req: NextRequest) {
  return editorRoute(req, { head, source, build: buildHostedComponent });
}
