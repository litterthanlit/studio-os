import dns from "node:dns/promises";
import { pinnedHttpsTransport, type PublicTransport } from "../../lib/render/public-fetch";

/**
 * Loads each font file once and gives the same bytes to every picture. Google Fonts sometimes sends
 * another build of the same font, which moves letters by a fraction of a pixel. Two pictures that
 * must match exactly cannot each load their own.
 */
export function sameFonts(
  load: PublicTransport = pinnedHttpsTransport(async (host) => (await dns.lookup(host, { all: true })).map(({ address }) => address)),
): PublicTransport {
  const files = new Map<string, { status: number; headers: Headers; body: ArrayBuffer }>();
  return async (url, init) => {
    let file = files.get(url);
    if (!file) {
      const response = await load(url, init);
      const loaded = { status: response.status, headers: response.headers, body: await response.arrayBuffer() };
      if (!response.ok) return new Response(loaded.body, loaded);
      // The first answer wins when two pages ask at once.
      file = files.get(url) ?? loaded;
      files.set(url, file);
    }
    return new Response(file.body, file);
  };
}
