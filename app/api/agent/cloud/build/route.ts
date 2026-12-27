import type { NextRequest } from "next/server";
import { builtRoute } from "@/lib/cloud/built/http";

export const maxDuration = 60;
export async function POST(req: NextRequest) {
  return builtRoute(req, "agent");
}
