import type { NextRequest } from "next/server";
import { cloudRoute } from "@/lib/cloud/http";

export const maxDuration = 240;
export async function POST(req: NextRequest) {
  return cloudRoute(req, "owner");
}
