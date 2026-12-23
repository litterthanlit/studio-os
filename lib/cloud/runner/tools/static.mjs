// Installed as a trusted server in the disposable VM. No request path or
// repository filename is ever passed to the filesystem or interpreted by Node.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const page = await readFile("index.html");
createServer((req, res) => {
  if (req.method !== "GET" || req.url !== "/" || req.headers.host !== "127.0.0.1:4137") {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
      "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:",
  });
  res.end(page);
}).listen(4137, "127.0.0.1");
