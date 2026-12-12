/**
 * Proof gate — SSRF-safe image fetching (finding S-11).
 *
 * Verifies fetchPublicImage refuses loopback, metadata IPs, .internal hosts,
 * non-HTTPS URLs, and oversized data URLs without opening any network connection,
 * while decoding valid inline image data URLs cleanly. Files on the configured Convex deployment
 * (NEXT_PUBLIC_CONVEX_URL origin, /api/storage/ path) are fetched even over local http; every
 * other path or port on that host is still refused, and a redirect out of storage is re-checked.
 *
 * Run: npm run proof:public-image-fetch
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fetchPublicImage } from "../lib/security/fetch-public-image";

async function main() {
  const previousConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  delete process.env.NEXT_PUBLIC_CONVEX_URL;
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

  // A stand-in for a local Convex deployment: storage files, one oversized file, one redirect out.
  const storagePaths: string[] = [];
  const storage = createServer((req, res) => {
    storagePaths.push(req.url ?? "");
    if (req.url === "/api/storage/big") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.alloc(64));
      return;
    }
    if (req.url === "/api/storage/redirect") {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/secret.png` });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "image/png; charset=binary" });
    res.end(Buffer.from([137, 80, 78, 71]));
  });
  await new Promise<void>((resolve) => storage.listen(0, "127.0.0.1", resolve));
  const storageOrigin = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`;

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

    // 2. DNS resolving to a private IP is refused with zero requests, with a readable message.
    await assert.rejects(
      () => fetchPublicImage("https://internal-rebind.example/img.png", { lookup: async () => ["10.0.0.5"] }),
      { message: "Image fetch refused (not a public https address)" },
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

    // 5. Malformed percent-encoding in a plain data URL is a clean "Invalid data URL" error.
    await assert.rejects(
      () => fetchPublicImage("data:image/svg+xml,%E0%A4%A"),
      { message: "Invalid data URL" },
    );

    // 6. Convex storage on the configured deployment origin is fetched over local http.
    process.env.NEXT_PUBLIC_CONVEX_URL = storageOrigin;
    const stored = await fetchPublicImage(`${storageOrigin}/api/storage/abc-123`, { timeoutMs: 2000 });
    assert.equal(stored.contentType, "image/png");
    assert.deepEqual(stored.body, Buffer.from([137, 80, 78, 71]));
    assert.deepEqual(storagePaths, ["/api/storage/abc-123"]);

    // 7. The same origin outside /api/storage/ (including a dot-segment escape), and other localhost ports, are refused.
    for (const url of [`${storageOrigin}/secret.png`, `${storageOrigin}/api/storage/../secret.png`, `${storageOrigin}/api/storage/%2e%2e/secret.png`, `${storageOrigin}/api/storage/%2E%2E/%2e%2e/secret.png`, `${storageOrigin}/api/storagex/abc`, `http://127.0.0.1:${port}/api/storage/abc`, `http://localhost:${port}/api/storage/abc`]) {
      await assert.rejects(
        () => fetchPublicImage(url, { lookup: failLookup, timeoutMs: 2000 }),
        { message: "Image fetch refused (not a public https address)" },
        `expected non-storage URL to be refused: ${url}`,
      );
    }
    assert.deepEqual(storagePaths, ["/api/storage/abc-123"], "no non-storage path reached the storage origin");

    // 8. A redirect from storage to another local address goes through the public check and is refused.
    await assert.rejects(
      () => fetchPublicImage(`${storageOrigin}/api/storage/redirect`, { lookup: failLookup, timeoutMs: 2000 }),
      { message: "Image fetch refused (not a public https address)" },
    );

    // 9. The byte cap still applies to storage files.
    await assert.rejects(
      () => fetchPublicImage(`${storageOrigin}/api/storage/big`, { maxBytes: 16, timeoutMs: 2000 }),
      { message: "Image fetch failed (image too large)" },
    );
    // 10. A configured deployment URL that is not http(s) has the opaque origin "null". It trusts
    // nothing: not a file: URL (also origin "null", path /api/storage/...), not the local storage server.
    for (const configured of ["data:text/plain,convex", "javascript:void(0)", "file:///srv/convex"]) {
      process.env.NEXT_PUBLIC_CONVEX_URL = configured;
      for (const url of ["file:///api/storage/abc", `${storageOrigin}/api/storage/abc-123`]) {
        await assert.rejects(
          () => fetchPublicImage(url, { lookup: failLookup, timeoutMs: 2000 }),
          { message: "Image fetch refused (not a public https address)" },
          `expected ${url} to be refused when NEXT_PUBLIC_CONVEX_URL=${configured}`,
        );
      }
    }
    assert.deepEqual(storagePaths, ["/api/storage/abc-123", "/api/storage/redirect", "/api/storage/big"], "a non-http deployment URL trusts no storage URL");
    process.env.NEXT_PUBLIC_CONVEX_URL = storageOrigin;

    assert.equal(requests, 0, "the redirect target and other localhost ports were never requested");
    assert.equal(connections, 0, "no TCP connection reached the non-storage listener");

    console.log("[proof:public-image-fetch] ok");
  } finally {
    if (previousConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
    else process.env.NEXT_PUBLIC_CONVEX_URL = previousConvexUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => storage.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
