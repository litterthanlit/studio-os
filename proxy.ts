import { isConvexConfigured } from "@/lib/convex/is-configured";
import { NextRequest, NextResponse } from "next/server";

const PUBLIC_PREFIXES = ["/auth", "/onboarding", "/share", "/published", "/.well-known", "/oauth"];
const PUBLIC_EXACT = ["/", "/privacy", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/icon.svg"];

function isPublic(pathname: string): boolean {
  return PUBLIC_EXACT.includes(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isApi(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublic(pathname) || isApi(pathname)) return NextResponse.next({ request });

  // Real access control is enforced in Convex functions. Until a Convex auth
  // provider is configured, production middleware must not pretend to validate
  // user identity from client-controlled data.
  if (process.env.NODE_ENV === "production" && process.env.STUDIO_OS_REQUIRE_AUTH === "true") {
    // Convex Auth is client-side. Only allow the ticket-exchange shell and
    // decision links that mount ComponentProjectGate before the canvas. Never
    // infer a signed-in identity from a query parameter or client cookie.
    if (isConvexConfigured()) {
      if (pathname === "/embed/canvas") return NextResponse.next({ request });
      const { searchParams } = request.nextUrl;
      const decision = searchParams.get("decision")?.trim();
      if (
        decision && /^[A-Za-z0-9_.:-]{1,120}$/.test(decision) &&
        searchParams.getAll("decision").length === 1
      ) {
        const room = /^\/projects\/([A-Za-z0-9_.:-]{1,120})$/.exec(pathname);
        if (room) {
          const canvas = request.nextUrl.clone();
          canvas.pathname = "/canvas";
          canvas.search = new URLSearchParams({ project: room[1]!, decision }).toString();
          return NextResponse.redirect(canvas);
        }
        if (
          pathname === "/canvas" && searchParams.getAll("project").length === 1 &&
          searchParams.get("project")?.trim()
        ) {
          return NextResponse.next({ request });
        }
      }
    }
    const url = request.nextUrl.clone();
    url.pathname = "/auth/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next({ request });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
