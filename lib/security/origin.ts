const DEFAULT_FALLBACK_ORIGIN = "https://studio-os.io";
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseHttpOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseVercelHostOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return parseHttpOrigin(trimmed);
  }
  if (/[\s,/\\?#@]/.test(trimmed)) return null;
  return parseHttpOrigin(`https://${trimmed}`);
}

function isLoopbackHttpOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === "http:" &&
      !parsed.username &&
      !parsed.password &&
      LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function candidateOriginsFromHostHeader(rawHost: string | null): string[] {
  if (!rawHost) return [];
  const trimmed = rawHost.trim();
  if (!trimmed || /[\s,/\\?#@]/.test(trimmed)) return [];
  const candidates: string[] = [];
  for (const scheme of ["https", "http"] as const) {
    const origin = parseHttpOrigin(`${scheme}://${trimmed}`);
    if (origin) candidates.push(origin);
  }
  return candidates;
}

/**
 * Resolves a trusted canonical origin for security-sensitive URLs (OAuth metadata,
 * token resource audience checks, in-process MCP base URL, and canvas deep links).
 *
 * Never trusts `X-Forwarded-Host` or `X-Forwarded-Proto`. Only accepts a candidate
 * origin from `req.url` or `Host` when it matches a configured deployment origin
 * (or loopback `req.url` in non-production / unconfigured local environments).
 */
export function canonicalOriginFromRequest(req: Request): string {
  const siteOrigin = parseHttpOrigin(process.env.SITE_URL);
  const appOrigin = parseHttpOrigin(process.env.NEXT_PUBLIC_APP_URL);
  const vercelProdOrigin = parseVercelHostOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  const vercelOrigin = parseVercelHostOrigin(process.env.VERCEL_URL);
  const vercelBranchOrigin = parseVercelHostOrigin(process.env.VERCEL_BRANCH_URL);

  const trustedOrigins = new Set<string>();
  for (const candidate of [
    siteOrigin,
    appOrigin,
    vercelProdOrigin,
    vercelOrigin,
    vercelBranchOrigin,
  ]) {
    if (candidate) trustedOrigins.add(candidate);
  }

  const primaryOrigin =
    siteOrigin ??
    appOrigin ??
    vercelProdOrigin ??
    vercelOrigin ??
    vercelBranchOrigin ??
    DEFAULT_FALLBACK_ORIGIN;

  let reqUrl: URL | null = null;
  try {
    reqUrl = new URL(req.url);
  } catch {
    reqUrl = null;
  }

  if (reqUrl && !reqUrl.username && !reqUrl.password && trustedOrigins.has(reqUrl.origin)) {
    return reqUrl.origin;
  }

  const rawHost = req.headers.get("host");
  for (const hostOrigin of candidateOriginsFromHostHeader(rawHost)) {
    if (trustedOrigins.has(hostOrigin)) {
      return hostOrigin;
    }
  }

  const allowLoopback = process.env.NODE_ENV !== "production" || trustedOrigins.size === 0;
  if (
    allowLoopback &&
    reqUrl &&
    isLoopbackHttpOrigin(reqUrl.origin) &&
    (!rawHost || rawHost.trim().toLowerCase() === reqUrl.host.toLowerCase())
  ) {
    return reqUrl.origin;
  }

  return primaryOrigin;
}
