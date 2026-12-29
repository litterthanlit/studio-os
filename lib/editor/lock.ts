// Nothing in a component's page may reach the network. Its policy covers requests. This covers what a policy can't.
import { createHash } from "node:crypto";

/**
 * Taken away before any of the app's code runs. WebRTC ignores every content policy, and would carry data out.
 * It opens each script, so the only code a page or a frame inside it can start is code that gives these up first.
 */
const GIVE_UP = `for(const n of ["RTCPeerConnection","webkitRTCPeerConnection","mozRTCPeerConnection","WebTransport"])try{Object.defineProperty(globalThis,n,{value:undefined})}catch{};`;
const SCRIPT = /<script(\s+type="module")?>([\s\S]*?)<\/script>/gi;

/**
 * Allows exactly the scripts the page holds, by their digest. A script this doesn't recognize, or one the
 * component writes later, never starts. Locking a page twice changes nothing.
 */
export function lockPage(page: string): string {
  const allowed = new Set<string>();
  // The browser reads these as it parses, so the digest has to be of the same text.
  const html = page.replace(/\r\n?/g, "\n").replace(/^<!doctype html>/i, "").replace(SCRIPT, (_, type = "", code: string) => {
    const text = code.startsWith(GIVE_UP) ? code : GIVE_UP + code;
    allowed.add(`'sha256-${createHash("sha256").update(text).digest("base64")}'`);
    return `<script${type}>${text}</script>`;
  });
  const policy = `default-src 'none'; script-src ${[...allowed].join(" ") || "'none'"}; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta http-equiv="x-dns-prefetch-control" content="off">${html}`;
}
