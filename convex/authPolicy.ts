/** True only when the stored user's email is verified and on the allowlist. */
export function isVerifiedAllowlistedAdmin(
  user: { email?: string | null; emailVerificationTime?: number | null } | null | undefined,
  allowlist: ReadonlySet<string>,
): boolean {
  if (!user?.emailVerificationTime) return false;
  const email = user.email?.trim().toLowerCase();
  return Boolean(email && allowlist.has(email));
}

/**
 * Where to send the browser after sign-in. Relative paths are joined to the
 * site. Absolute URLs are accepted only when their origin equals the site's.
 */
export function resolveAuthRedirect(siteUrl: string, redirectTo: string | null | undefined): string {
  const site = siteUrl.replace(/\/$/, "");
  if (!redirectTo) return site;
  if (redirectTo.startsWith("/") && !redirectTo.startsWith("//") && !redirectTo.includes("://") && !redirectTo.includes("\\")) {
    return `${site}${redirectTo}`;
  }
  try {
    if (new URL(redirectTo).origin === new URL(site).origin) return redirectTo;
  } catch {
    // Not a URL: fall through to the site root.
  }
  return site;
}
