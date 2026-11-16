// lib/security/public-address.ts
// Server-only: is an address safe for server-side code to fetch?

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

function isPrivateIPv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number];
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 0 && octets[2] === 0); // 192.0.0.0/24 IETF protocol assignments
}

/** IPv4 octets from two 16-bit groups. */
function octetsOf(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

/** The eight 16-bit groups of a valid IPv6 address (dotted IPv4 tail allowed). */
function ipv6Groups(ip: string): number[] {
  let text = ip;
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const [a, b, c, d] = tail.split(".").map(Number) as [number, number, number, number];
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  return [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...rest].map((group) => parseInt(group, 16));
}

/**
 * True for loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges.
 * IPv6 forms that carry an IPv4 address (mapped, IPv4-translated, IPv4-compatible, NAT64
 * 64:ff9b::/96, 6to4 2002::/16) are judged by that IPv4 address.
 */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase();
  if (isIP(ip) === 4) return isPrivateIPv4(ip.split(".").map(Number));
  if (isIP(ip) === 6) {
    const g = ipv6Groups(ip);
    const zeroUpTo = (count: number) => g.slice(0, count).every((group) => group === 0);
    if (zeroUpTo(7) && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
    if (zeroUpTo(5) && g[5] === 0xffff) return isPrivateIPv4(octetsOf(g[6]!, g[7]!)); // ::ffff:a.b.c.d
    if (zeroUpTo(4) && g[4] === 0xffff && g[5] === 0) return isPrivateIPv4(octetsOf(g[6]!, g[7]!)); // ::ffff:0:a.b.c.d (IPv4-translated)
    if (zeroUpTo(6)) return isPrivateIPv4(octetsOf(g[6]!, g[7]!)); // ::a.b.c.d (IPv4-compatible)
    if (g[0] === 0x64 && g[1] === 0xff9b) {
      // 64:ff9b::/96 is NAT64 to the embedded IPv4; 64:ff9b:1::/48 is local-use NAT64.
      return g.slice(2, 6).every((group) => group === 0) ? isPrivateIPv4(octetsOf(g[6]!, g[7]!)) : true;
    }
    if (g[0] === 0x2002) return isPrivateIPv4(octetsOf(g[1]!, g[2]!)); // 6to4
    const first = g[0]!;
    return (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
      (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
      (first & 0xffc0) === 0xfec0 || // fec0::/10 site-local
      (first & 0xff00) === 0xff00; // ff00::/8 multicast
  }
  return true; // not an IP literal: callers resolve the name first
}

const BLOCKED_HOSTS = /(^|\.)(localhost|local|internal|localdomain)$|^metadata\.google\.internal$/i;
/** Names that never resolve to a public address, even when the proxy resolves for us. */
const NEVER_PUBLIC_NAMES = /(^|\.)(localhost|local|internal)$/i;

export type AddressLookup = (hostname: string) => Promise<string[]>;

const systemLookup: AddressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true })).map((entry) => entry.address);

/**
 * True when `value` is an https URL without credentials whose host is public.
 * A name that cannot be resolved is allowed only behind an egress proxy
 * (HTTPS_PROXY), where the proxy does the resolving.
 */
export async function isPublicHttpsUrl(value: string, lookup: AddressLookup = systemLookup): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  // `localhost.` is `localhost`: test the name without its trailing dots.
  const host = url.hostname.replace(/\.+$/, "");
  if (!host) return false;
  if (BLOCKED_HOSTS.test(host)) return false;
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) return !isPrivateAddress(bare);
  try {
    const addresses = await lookup(host);
    return addresses.length > 0 && addresses.every((address) => !isPrivateAddress(address));
  } catch {
    if (NEVER_PUBLIC_NAMES.test(host)) return false;
    return Boolean(process.env.HTTPS_PROXY?.trim() || process.env.https_proxy?.trim());
  }
}
