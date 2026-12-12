import GitHub from "@auth/core/providers/github";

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

export type OAuthClientCredentials = {
  clientId: string;
  clientSecret: string;
};

export type GitHubEmailRecord = {
  email?: string | null;
  primary?: boolean;
  verified?: boolean;
};

export type GitHubRawProfile = {
  id: number | string;
  name?: string | null;
  login?: string | null;
  avatar_url?: string | null;
  email?: string | null;
  emailVerified?: boolean;
};

function trimmedEnv(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveResendApiKey(
  env: Record<string, string | undefined> = process.env,
): string | null {
  return trimmedEnv(env.AUTH_RESEND_KEY) ?? trimmedEnv(env.RESEND_API_KEY);
}

export function resolveOAuthCredentials(
  clientId: string | undefined,
  clientSecret: string | undefined,
): OAuthClientCredentials | null {
  const id = trimmedEnv(clientId);
  const secret = trimmedEnv(clientSecret);
  if (!id || !secret) return null;
  return { clientId: id, clientSecret: secret };
}

/**
 * Single source of truth for which Convex Auth providers have their required
 * credentials configured in the current deployment environment.
 */
export function getConfiguredAuthProviders(
  env: Record<string, string | undefined> = process.env,
): ConfiguredAuthProviders {
  return {
    google: Boolean(resolveOAuthCredentials(env.AUTH_GOOGLE_ID, env.AUTH_GOOGLE_SECRET)),
    github: Boolean(resolveOAuthCredentials(env.AUTH_GITHUB_ID, env.AUTH_GITHUB_SECRET)),
    resend: Boolean(resolveResendApiKey(env)),
    password: true,
    anonymous: env.ENABLE_ANON_DEV_AUTH === "true",
  };
}

/**
 * Selects a verified email address from GitHub's `/user/emails` response.
 * Never trusts `/user.email` alone because GitHub can return an unverified
 * address there. Prefers a verified primary email, then a verified email
 * matching the profile's public email, then any verified email; returns null
 * if GitHub reports no verified email.
 */
export function selectVerifiedGitHubEmail(
  emails: readonly GitHubEmailRecord[] | null | undefined,
  profileEmail?: string | null,
): string | null {
  if (!Array.isArray(emails)) return null;
  const verified = emails.filter(
    (entry): entry is GitHubEmailRecord & { email: string } =>
      entry?.verified === true &&
      typeof entry.email === "string" &&
      entry.email.trim().length > 0,
  );
  if (verified.length === 0) return null;
  const primary = verified.find((entry) => entry.primary === true);
  if (primary) return primary.email.trim();
  const normalizedProfile = profileEmail?.trim().toLowerCase();
  if (normalizedProfile) {
    const matchingProfile = verified.find(
      (entry) => entry.email.trim().toLowerCase() === normalizedProfile,
    );
    if (matchingProfile) return matchingProfile.email.trim();
  }
  return verified[0]!.email.trim();
}

/**
 * Builds the Convex Auth user profile for GitHub OAuth.
 * Always emits an explicit `emailVerified` boolean and omits `email` unless
 * GitHub explicitly verified it via `/user/emails`, preventing unverified
 * GitHub emails from linking to existing accounts or unlocking the admin allowlist.
 */
export function buildVerifiedGitHubAuthProfile(profile: GitHubRawProfile) {
  const verifiedEmail =
    profile.emailVerified === true &&
    typeof profile.email === "string" &&
    profile.email.trim().length > 0
      ? profile.email.trim()
      : null;

  return {
    id: String(profile.id),
    ...(profile.name ?? profile.login ? { name: (profile.name ?? profile.login)! } : {}),
    ...(profile.avatar_url ? { image: profile.avatar_url } : {}),
    emailVerified: verifiedEmail !== null,
    ...(verifiedEmail !== null ? { email: verifiedEmail } : {}),
  };
}

/**
 * Configures the GitHub OAuth provider so Convex Auth NEVER trusts an
 * unverified GitHub email for account linking or admin allowlist checks.
 */
export function createVerifiedGitHubProvider(credentials: OAuthClientCredentials) {
  return GitHub({
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    allowDangerousEmailAccountLinking: false,
    userinfo: {
      url: "https://api.github.com/user",
      async request({
        tokens,
        provider,
      }: {
        tokens: { access_token?: string };
        provider: { userinfo?: { url?: string | URL } | string };
      }) {
        const userUrl =
          typeof provider.userinfo === "object" && provider.userinfo?.url
            ? String(provider.userinfo.url)
            : "https://api.github.com/user";
        const headers = {
          Authorization: `Bearer ${tokens.access_token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "studio-os-auth",
        };
        const userRes = await fetch(userUrl, { headers });
        if (!userRes.ok) {
          throw new Error(`GitHub user profile request failed (${userRes.status})`);
        }
        const profile = (await userRes.json()) as GitHubRawProfile;

        let verifiedEmail: string | null = null;
        try {
          const emailsUrl = `${userUrl.replace(/\/+$/, "")}/emails`;
          const emailsRes = await fetch(emailsUrl, { headers });
          if (emailsRes.ok) {
            const emails = (await emailsRes.json()) as GitHubEmailRecord[];
            verifiedEmail = selectVerifiedGitHubEmail(emails, profile.email);
          }
        } catch {
          verifiedEmail = null;
        }

        return {
          ...profile,
          email: verifiedEmail,
          emailVerified: verifiedEmail !== null,
        };
      },
    },
    profile(profile) {
      return buildVerifiedGitHubAuthProfile(profile as GitHubRawProfile);
    },
  });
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
