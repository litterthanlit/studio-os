import type { NextRequest } from "next/server";
import { editorRoute } from "@/lib/editor/http";

export const maxDuration = 30;
export async function POST(req: NextRequest) {
  return editorRoute(req);
}
