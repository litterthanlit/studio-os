import { timingSafeEqual } from "node:crypto";
import { Drive, DriveAPIError } from "@vercel/sandbox";
import { getConvexInternalApiSecret } from "@/lib/convex/server";
import { deletionHeader, driveName } from "@/lib/editor/cloud/install";

// No request body or caller-supplied Vercel scope. Convex can ask this
// deployment to remove only a specific, retired editor install.
export async function POST(request: Request) {
  const secret = getConvexInternalApiSecret();
  const header = request.headers.get("authorization") ?? "";
  const [, drive, timestamp] = header.split(".");
  if (!secret || !driveName.test(drive) || !/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 300_000)
    return new Response(null, { status: 403 });
  const expected = Buffer.from(await deletionHeader(drive, Number(timestamp), secret));
  const actual = Buffer.from(header);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return new Response(null, { status: 403 });
  const signal = AbortSignal.timeout(10_000);
  try {
    const saved = await Drive.get({ name: drive, signal });
    if (saved.name !== drive) throw new Error();
    await saved.delete({ signal });
  } catch (error) {
    if (!(error instanceof DriveAPIError && error.response.status === 404)) return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 204 });
}
