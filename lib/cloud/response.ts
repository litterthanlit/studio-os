import { NextResponse } from "next/server";

// Keep one private response per committed revision, even when combining a
// dense PNG with a live layout would exceed the host's buffered body limit.
export function cloudResult(value: unknown) {
  const json = JSON.stringify(value);
  const init = { headers: { "Cache-Control": "private, no-store", "Content-Type": "application/json" } };
  if (Buffer.byteLength(json) <= 4_000_000) return new NextResponse(json, init);
  const bytes = new TextEncoder().encode(json);
  let offset = 0;
  return new NextResponse(new ReadableStream<Uint8Array>({
    pull(controller) {
      const end = Math.min(offset + 64 * 1024, bytes.length);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
      if (offset === bytes.length) controller.close();
    },
  }), init);
}
