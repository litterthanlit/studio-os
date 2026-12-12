import { NextRequest, NextResponse } from "next/server";
import { safeRedirectPath } from "@/lib/utils";

export async function GET(request: NextRequest) {
  const next = safeRedirectPath(request.nextUrl.searchParams.get("next"));
  const target = new URL(next, request.nextUrl.origin);
  if (target.origin !== request.nextUrl.origin) {
    return NextResponse.redirect(new URL("/home", request.nextUrl.origin));
  }
  return NextResponse.redirect(target);
}
