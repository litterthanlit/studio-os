import type { NextRequest } from "next/server";
import { receiveReport } from "@/lib/feedback-server";

export async function POST(request: NextRequest) {
  return receiveReport(request);
}
