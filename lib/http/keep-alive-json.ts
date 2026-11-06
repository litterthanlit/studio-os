/**
 * A JSON response for slow work (model calls, renders): streams a space every 5 s while `work`
 * runs, then the JSON body. Leading whitespace is valid JSON, and the bytes keep proxies that
 * drop silent requests (some cut at 30 s) from closing the connection.
 */
export function keepAliveJson(work: () => Promise<Record<string, unknown>>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const keepAlive = setInterval(() => controller.enqueue(encoder.encode(" ")), 5_000);
      let body: Record<string, unknown>;
      try {
        body = await work();
      } catch (error) {
        body = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      clearInterval(keepAlive);
      controller.enqueue(encoder.encode(JSON.stringify(body)));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
