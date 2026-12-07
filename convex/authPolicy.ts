/** True only when the stored user's email is verified and on the allowlist. */
export function isVerifiedAllowlistedAdmin(
  user: { email?: string | null; emailVerificationTime?: number | null } | null | undefined,
  allowlist: ReadonlySet<string>,
): boolean {
  if (!user?.emailVerificationTime) return false;
  const email = user.email?.trim().toLowerCase();
  return Boolean(email && allowlist.has(email));
}

export type ConfiguredAuthProviders = {
  google: boolean;
  github: boolean;
  resend: boolean;
  password: boolean;
  anonymous: boolean;
};

function hasNonEmptyEnv(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Single source of truth for which Convex Auth providers have their required
 * credentials configured in the current deployment environment.
 */
export function getConfiguredAuthProviders(
  env: Record<string, string | undefined> = process.env,
): ConfiguredAuthProviders {
  return {
    google: hasNonEmptyEnv(env.AUTH_GOOGLE_ID) && hasNonEmptyEnv(env.AUTH_GOOGLE_SECRET),
    github: hasNonEmptyEnv(env.AUTH_GITHUB_ID) && hasNonEmptyEnv(env.AUTH_GITHUB_SECRET),
    resend: hasNonEmptyEnv(env.AUTH_RESEND_KEY) || hasNonEmptyEnv(env.RESEND_API_KEY),
    password: true,
    anonymous: env.ENABLE_ANON_DEV_AUTH === "true",
  };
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
