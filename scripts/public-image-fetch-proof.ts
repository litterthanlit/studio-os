/**
 * Proof gate — SSRF-safe image fetching (finding S-11).
 *
 * Verifies fetchPublicImage refuses loopback, metadata IPs, .internal hosts,
 * non-HTTPS URLs, and oversized data URLs without opening any network connection,
 * while decoding valid inline image data URLs cleanly.
 *
 * Run: npm run proof:public-image-fetch
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fetchPublicImage } from "../lib/security/fetch-public-image";

async function main() {
  let requests = 0;
  let connections = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.writeHead(200, { "content-type": "image/png" });
    res.end("secret");
  });
  server.on("connection", () => {
    connections++;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    // 1. Refuses loopback HTTP/HTTPS, metadata IPs, trailing-dot localhost, .internal, file:
    const hostileUrls = [
      `http://127.0.0.1:${port}/secret.png`,
      `https://127.0.0.1:${port}/secret.png`,
      `https://localhost.:${port}/secret.png`,
      "https://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "http://example.com/plain-http.png",
      "file:///etc/passwd",
    ];
    const failLookup = async () => ["127.0.0.1"];
    for (const url of hostileUrls) {
      await assert.rejects(
        () => fetchPublicImage(url, { lookup: failLookup, timeoutMs: 2000 }),
        /refused|failed/i,
        `expected hostile URL to be refused: ${url}`,
      );
    }
    assert.equal(requests, 0, "no HTTP request reached loopback listener");
    assert.equal(connections, 0, "no TCP connection reached loopback listener");

    // 2. DNS resolving to a private IP is refused with zero requests.
    await assert.rejects(
      () => fetchPublicImage("https://internal-rebind.example/img.png", { lookup: async () => ["10.0.0.5"] }),
      /refused/i,
    );

    // 3. Valid base64 data URL decodes cleanly and preserves MIME type.
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const dataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
    const decoded = await fetchPublicImage(dataUrl);
    assert.equal(decoded.contentType, "image/png");
    assert.deepEqual(decoded.body, pngBytes);

    // 4. Oversized data URL is rejected.
    await assert.rejects(
      () => fetchPublicImage(dataUrl, { maxBytes: 4 }),
      /size limit/i,
    );

    console.log("[proof:public-image-fetch] ok");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
