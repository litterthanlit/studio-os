import Google from "@auth/core/providers/google";
import Resend from "@auth/core/providers/resend";
import { Anonymous } from "@convex-dev/auth/providers/Anonymous";
import { ConvexCredentials, type ConvexCredentialsUserConfig } from "@convex-dev/auth/providers/ConvexCredentials";
import { Password } from "@convex-dev/auth/providers/Password";
import { convexAuth } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { passwordErrorCode } from "../lib/auth/password-sign-in";
import { EMBED_TICKET_PREFIX, hashEmbedTicket } from "../lib/embed/embed-ticket";
import {
  adminEmails,
  canReadProject,
  canWriteProject,
  ensureAllowlistedAdminRole,
  getCurrentUser,
  getSessionProjectScope,
  getUserByToken,
  now,
  requireAdmin,
  requireIdentity,
  requireProjectOwner,
  requireUnscopedUser,
  requireUser,
  syncStudioUserRecord,
  writeAuditLog,
} from "./authHelpers";
import {
  createVerifiedGitHubProvider,
  getConfiguredAuthProviders,
  resolveAuthRedirect,
  resolveOAuthCredentials,
  resolveResendApiKey,
} from "./authPolicy";

export {
  adminEmails,
  canReadProject,
  canWriteProject,
  ensureAllowlistedAdminRole,
  getCurrentUser,
  getSessionProjectScope,
  getUserByToken,
  now,
  requireAdmin,
  requireIdentity,
  requireProjectOwner,
  requireUnscopedUser,
  requireUser,
  syncStudioUserRecord,
  writeAuditLog,
};

function authFromAddress() {
  return (
    process.env.AUTH_EMAIL_FROM ??
    process.env.RESEND_FROM_EMAIL ??
    "Studio OS <noreply@studio-os.io>"
  );
}

/**
 * Email and password sign-in whose expected failures reach the browser as codes. A production Convex
 * deployment replaces a plain Error with "Server Error", so the page could not say what was wrong.
 */
function createPasswordProvider() {
  const provider = Password() as ReturnType<typeof Password> & { options: ConvexCredentialsUserConfig };
  const { authorize } = provider.options;
  provider.options.authorize = async (params, ctx) => {
    try {
      return await authorize(params, ctx);
    } catch (error) {
      const code = passwordErrorCode(error instanceof Error ? error.message : "");
      if (code) throw new ConvexError({ code });
      throw error;
    }
  };
  return provider;
}

const configuredProviders = getConfiguredAuthProviders();
const googleCredentials = resolveOAuthCredentials(
  process.env.AUTH_GOOGLE_ID,
  process.env.AUTH_GOOGLE_SECRET,
);
const githubCredentials = resolveOAuthCredentials(
  process.env.AUTH_GITHUB_ID,
  process.env.AUTH_GITHUB_SECRET,
);
const resendApiKey = resolveResendApiKey();

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    createPasswordProvider(),
    Resend({
      from: authFromAddress(),
      ...(resendApiKey ? { apiKey: resendApiKey } : {}),
    }),
    ...(configuredProviders.google && googleCredentials
      ? [
          Google({
            clientId: googleCredentials.clientId,
            clientSecret: googleCredentials.clientSecret,
          }),
        ]
      : []),
    ...(configuredProviders.github && githubCredentials
      ? [createVerifiedGitHubProvider(githubCredentials)]
      : []),
    ConvexCredentials({
      id: "embed-ticket",
      authorize: async (credentials, ctx) => {
        const ticket = credentials.ticket;
        if (
          typeof ticket !== "string" ||
          !ticket.startsWith(EMBED_TICKET_PREFIX) ||
          ticket.length <= EMBED_TICKET_PREFIX.length
        ) {
          return null;
        }
        const ticketHash = await hashEmbedTicket(ticket);
        const consumed = await ctx.runMutation(internal.embedSessions.consumeTicket, {
          ticketHash,
        });
        if (!consumed) return null;
        return { userId: consumed.userId, sessionId: consumed.sessionId };
      },
    }),
    // Anonymous guest sign-in is opt-in for dev/preview Convex deployments only;
    // production leaves ENABLE_ANON_DEV_AUTH unset so unauthenticated guest sessions stay off.
    ...(process.env.ENABLE_ANON_DEV_AUTH === "true" ? [Anonymous] : []),
  ],
  callbacks: {
    async redirect({ redirectTo }) {
      const site = (process.env.SITE_URL ?? "").replace(/\/$/, "");
      // Without SITE_URL the auth library crashes on a relative URL with an unreadable error.
      if (!site) throw new Error("SITE_URL is not set on this Convex deployment. Set it to the site's address.");
      return resolveAuthRedirect(site, redirectTo);
    },
    async afterUserCreatedOrUpdated(ctx, { userId, profile }) {
      await syncStudioUserRecord(ctx, userId, {
        email: profile.email ?? null,
        name: typeof profile.name === "string" ? profile.name : null,
        pictureUrl: typeof profile.image === "string" ? profile.image : null,
      });
    },
  },
});
