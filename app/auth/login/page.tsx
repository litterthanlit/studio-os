"use client";

import { SendFeedback } from "@/components/modals/send-feedback";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuthActions } from "@convex-dev/auth/react";
import { useQuery } from "convex/react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { api } from "@/convex/_generated/api";
import type { ConfiguredAuthProviders } from "@/convex/authPolicy";
import { describePasswordError, type PasswordFlow, type SignInProblem } from "@/lib/auth/password-sign-in";
import { isConvexConfigured } from "@/lib/convex/is-configured";
import { cn, safeRedirectPath } from "@/lib/utils";

// Branch preview aliases look like <project>-git-<branch>-<team>.vercel.app.
// main's alias serves production, so it is excluded.
function isPreviewHost(hostname: string): boolean {
  return hostname.endsWith(".vercel.app") && hostname.includes("-git-") && !hostname.includes("-git-main-");
}

type Method = PasswordFlow | "github" | "google" | "anonymous" | "resend";
type State = "idle" | "sent" | "error" | Method;
type ProviderButtonProps = { busy: boolean; redirecting: boolean; onClick: () => void };

export default function LoginPage() {
  return (
    <React.Suspense>
      {isConvexConfigured() ? <LoginContent /> : <LoginUnconfigured />}
    </React.Suspense>
  );
}

function LoginUnconfigured() {
  return (
    <div data-sign-in className="relative flex min-h-dvh flex-col items-center justify-center bg-bg-primary px-6 py-6">
      <div className="relative w-full max-w-[360px] space-y-4 text-center">
        <h1 className="text-[22px] font-medium tracking-[-0.02em] text-text-primary">
          Sign-in is unavailable
        </h1>
        <p className="text-[13px] text-text-secondary">
          Studio can’t connect to the sign-in service. Try again later.
        </p>
        <button type="button" className="shell-focus min-h-11 px-4 underline" onClick={() => location.reload()}>Try again</button>
        <SendFeedback screen="signIn" />
      </div>
    </div>
  );
}

function GitHubButton({ busy, redirecting, onClick }: ProviderButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={cn(
        "flex w-full cursor-pointer items-center justify-center gap-3 rounded-[4px] border py-2.5 text-sm font-medium transition-[opacity,background-color] duration-200 ease-out",
        "border-border-subtle bg-transparent text-text-secondary hover:bg-card-bg hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-60"
      )}
    >
      {redirecting ? (
        <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
        </svg>
      )}
      {redirecting ? "Redirecting to GitHub…" : "Continue with GitHub"}
    </button>
  );
}

function GoogleButton({ busy, redirecting, onClick }: ProviderButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={cn(
        "flex w-full cursor-pointer items-center justify-center gap-3 rounded-[4px] border py-2.5 text-sm font-medium transition-[opacity,background-color] duration-200 ease-out",
        "border-border-subtle bg-transparent text-text-secondary hover:bg-card-bg hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-60"
      )}
    >
      {redirecting ? (
        <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-4 w-4" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
          <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
          <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
          <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
        </svg>
      )}
      {redirecting ? "Redirecting to Google…" : "Continue with Google"}
    </button>
  );
}

function buildLoginSubtitle(providers: {
  github: boolean;
  google: boolean;
  resend: boolean;
  password: boolean;
}): string {
  if (providers.password) {
    return "New here? Enter your email and a password, then choose Create account.";
  }
  const parts: string[] = [];
  if (providers.github) parts.push("GitHub");
  if (providers.google) parts.push("Google");
  if (providers.resend) parts.push("magic link");
  parts.push("email and password");
  if (parts.length === 1) {
    return "Sign in with your email and password.";
  }
  const last = parts.pop()!;
  const joined = `${parts.join(", ")}, or ${last}`;
  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}.`;
}

class AuthProviderDiscoveryBoundary extends React.Component<
  { onError: () => void; children: React.ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    this.props.onError();
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

function AuthProviderDiscovery({
  onChange,
}: {
  onChange: (providers: ConfiguredAuthProviders) => void;
}) {
  const providers = useQuery(api.users.authProviders, {});
  React.useEffect(() => {
    if (providers) onChange(providers);
  }, [onChange, providers]);
  return null;
}

function LoginContent() {
  const reduced = useReducedMotion();
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = safeRedirectPath(searchParams.get("next"));
  function finishSignIn() {
    // The component editor's frame policy applies to a full document load.
    if (next.startsWith("/cloud/editor?")) window.location.replace(next);
    else router.replace(next);
  }
  const { signIn } = useAuthActions();
  const [availableProviders, setAvailableProviders] =
    React.useState<ConfiguredAuthProviders | null>(null);
  const [providerDiscoveryFailed, setProviderDiscoveryFailed] = React.useState(false);
  const handleProviderDiscoveryError = React.useCallback(() => {
    setProviderDiscoveryFailed(true);
  }, []);
  const showGitHub = !providerDiscoveryFailed && availableProviders?.github === true;
  const showGoogle = !providerDiscoveryFailed && availableProviders?.google === true;
  const hasOAuthProvider = showGitHub || showGoogle;
  const resendEnabled = !providerDiscoveryFailed && availableProviders?.resend === true;
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPasswordOverride, setShowPasswordOverride] = React.useState(false);
  // Keep password sign-in immediately usable whenever magic links are unavailable
  // or provider discovery failed (e.g. frontend deployed ahead of Convex).
  const showPassword = showPasswordOverride || providerDiscoveryFailed || availableProviders?.resend === false;
  const [state, setState] = React.useState<State>("idle");
  const [problem, setProblem] = React.useState<SignInProblem | null>(null);
  const busy = state !== "idle" && state !== "sent" && state !== "error";
  const request = React.useRef(0);

  // Even a provider that resolves immediately can leave us here if its redirect is blocked.
  React.useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => {
      request.current++;
      setState("error");
      setProblem({ title: "Studio is still waiting for a response. Check your connection and try again." });
    }, 20_000);
    return () => clearTimeout(timer);
  }, [busy]);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  // Local dev and Vercel branch previews (test copies) get one-click guest sign-in.
  // Decided from the hostname at runtime: this Vercel project exposes no VERCEL_ENV
  // at build time, so a build-time check is always false.
  const [isDev, setIsDev] = React.useState(process.env.NODE_ENV !== "production");
  React.useEffect(() => {
    if (isPreviewHost(window.location.hostname)) setIsDev(true);
  }, []);
  // The Convex deployment registers the Anonymous provider only when ENABLE_ANON_DEV_AUTH is
  // "true"; require both the local mirror flag and live Convex confirmation when loaded.
  const anonAuthEnabled =
    process.env.NEXT_PUBLIC_ENABLE_ANON_DEV_AUTH === "true" &&
    (availableProviders?.anonymous ?? true);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function attempt(method: Method, start: () => ReturnType<typeof signIn>) {
    if (busy) return;
    const current = ++request.current;
    setState(method);
    setProblem(null);
    try {
      const result = await start();
      if (request.current !== current) return;
      if (method === "resend") setState("sent");
      else if (result.signingIn) finishSignIn();
      // Google and GitHub navigate to the provider in signIn.
      else if (method !== "google" && method !== "github") {
        setState("error");
        setProblem({ title: "Sign-in didn’t finish. Try again." });
      }
    } catch (error) {
      if (request.current !== current) return;
      setState("error");
      if (method === "signIn" || method === "signUp") {
        setProblem(describePasswordError(error, method));
        // Selected, so typing replaces a password the browser filled in.
        passwordRef.current?.select();
      } else {
        const messages = {
          github: "Couldn’t open GitHub sign-in. Try again or use your email and password.",
          google: "Couldn’t open Google sign-in. Try again or use your email and password.",
          resend: "Couldn’t send the sign-in link. Check your email address and try again or use a password.",
          anonymous: "Couldn’t start a guest session. Try again or sign in with your email and password.",
        };
        setProblem({ title: messages[method] });
      }
    }
  }

  function handlePassword(flow: PasswordFlow) {
    if (!email.trim() || busy) return;
    if (password.length < 8) {
      setState("error");
      setProblem({ title: "Password must be at least 8 characters." });
      return;
    }
    const formData = new FormData();
    formData.set("email", email.trim());
    formData.set("password", password);
    formData.set("flow", flow);
    void attempt(flow, () => signIn("password", formData));
  }

  return (
    <div data-sign-in className="relative flex min-h-dvh flex-col items-center justify-center bg-bg-primary px-6 py-6">
      <AuthProviderDiscoveryBoundary onError={handleProviderDiscoveryError}>
        <AuthProviderDiscovery onChange={setAvailableProviders} />
      </AuthProviderDiscoveryBoundary>
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            "radial-gradient(ellipse 640px 420px at 50% 46%, rgba(75,87,219,0.055) 0%, transparent 70%)",
        }}
      />

      <div className="relative w-full max-w-[360px]">
        <div className="mb-10 flex justify-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-[4px] border border-border-subtle bg-card-bg">
            <svg
              viewBox="0 0 24 24"
              className="h-6 w-6 text-accent"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
              <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
              <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
              <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
            </svg>
          </div>
        </div>

        <AnimatePresence initial={false} mode="wait">
          {state === "sent" ? (
            <motion.div
              key="sent"
              initial={reduced ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -6 }}
              transition={{ duration: reduced ? 0 : 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-6 text-center"
            >
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[4px] border border-accent/25 bg-accent/10">
                <svg
                  viewBox="0 0 24 24"
                  className="h-5 w-5 text-accent"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M22 2L11 13" />
                  <path d="M22 2L15 22l-4-9-9-4 20-7z" />
                </svg>
              </div>

              <div className="space-y-1.5">
                <h1 className="text-[22px] font-medium tracking-[-0.02em] text-text-primary">
                  Check your inbox
                </h1>
                <p className="text-[13px] text-text-secondary">
                  Magic link sent to{" "}
                  <span className="text-text-secondary">{email}</span>
                </p>
              </div>

              <button
                type="button"
                onClick={() => { setState("idle"); setProblem(null); }}
                className="min-h-11 text-[13px] text-text-secondary transition-colors duration-200 hover:text-text-primary"
              >
                Use a different email
              </button>
            </motion.div>
          ) : (
            <motion.div
              key="form"
              initial={reduced ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0, y: -6 }}
              transition={{ duration: reduced ? 0 : 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-6"
            >
              <div className="space-y-2">
                <h1 className="text-[26px] font-medium leading-tight tracking-[-0.02em] text-text-primary">
                  Sign in to<br />Studio OS
                </h1>
                <p className="text-[13px] text-text-secondary">
                  {buildLoginSubtitle({
                    github: showGitHub,
                    google: showGoogle,
                    resend: resendEnabled,
                    password: showPassword,
                  })}
                </p>
              </div>

              {hasOAuthProvider ? (
                <>
                  <div className="space-y-2.5">
                    {showGitHub ? (
                      <GitHubButton
                        busy={busy} redirecting={state === "github"}
                        onClick={() => void attempt("github", () => signIn("github", { redirectTo: next }))}
                      />
                    ) : null}
                    {showGoogle ? (
                      <GoogleButton
                        busy={busy} redirecting={state === "google"}
                        onClick={() => void attempt("google", () => signIn("google", { redirectTo: next }))}
                      />
                    ) : null}
                  </div>

                  <div className="relative flex items-center gap-3">
                    <div className="h-px flex-1 bg-border-subtle" />
                    <span className="text-[11px] text-text-secondary">or continue with email</span>
                    <div className="h-px flex-1 bg-border-subtle" />
                  </div>
                </>
              ) : null}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (showPassword) handlePassword("signIn");
                  else if (resendEnabled && email.trim())
                    void attempt("resend", () => signIn("resend", { email: email.trim(), redirectTo: next }));
                }}
                className="space-y-4"
              >
                <div>
                  <label htmlFor="studio-email" className="text-[13px] font-medium text-text-secondary">Email</label>
                  <input
                    id="studio-email"
                    ref={inputRef}
                    type="email"
                    readOnly={busy}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                    autoComplete="email"
                    aria-label="Email"
                    className={cn(
                      "w-full border-b bg-transparent py-2 text-[17px] text-text-primary outline-none placeholder:text-text-secondary",
                      "transition-[border-color] duration-200 ease-out",
                      email.trim()
                        ? "border-border-hover"
                        : "border-border-subtle focus:border-border-secondary"
                    )}
                  />
                </div>

                {showPassword ? (
                  <div>
                    <label htmlFor="studio-password" className="text-[13px] font-medium text-text-secondary">Password</label>
                    <span id="password-hint" className={password ? "ml-2 text-[13px] text-text-secondary" : "sr-only"}>At least 8 characters</span>
                    <input
                      id="studio-password"
                      ref={passwordRef}
                      type="password"
                      readOnly={busy}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Password (8+ characters)"
                      autoComplete="current-password"
                      aria-label="Password"
                      aria-describedby={state === "error" ? "password-hint sign-in-problem" : "password-hint"}
                      className="w-full border-b border-border-subtle bg-transparent py-2 text-[17px] text-text-primary outline-none placeholder:text-text-secondary focus:border-border-secondary"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { setShowPasswordOverride(true); setProblem(null); setState("idle"); }}
                    className="cursor-pointer min-h-11 text-[13px] text-text-secondary transition-colors hover:text-text-primary"
                  >
                    Use a password instead
                  </button>
                )}

                {/* Animating the alert height moves the retry buttons during a press. */}
                {state === "error" && problem && (
                  <div
                    id="sign-in-problem"
                    role="alert"
                    className="pointer-events-none space-y-1 text-[13px] leading-normal"
                  >
                    <p className="font-medium text-error">{problem.title}</p>
                    {problem.detail ? <p className="text-text-secondary">{problem.detail}</p> : null}
                  </div>
                )}

                {resendEnabled && !showPassword ? (
                  <button
                    type="submit"
                    disabled={!email.trim() || busy}
                    className={cn(
                      "w-full rounded-[4px] py-2.5 text-sm font-medium transition-[opacity,background-color] duration-200 ease-out",
                      email.trim() && !busy
                        ? "cursor-pointer bg-accent text-white hover:opacity-90"
                        : "cursor-not-allowed bg-accent/15 text-white/25"
                    )}
                  >
                    {state === "resend" ? "Sending…" : "Send magic link"}
                  </button>
                ) : null}

                {showPassword ? (
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={!email.trim() || password.length < 8 || busy}
                      className="flex-1 cursor-pointer rounded-[4px] bg-accent py-2.5 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {state === "signIn" ? "Signing in…" : "Sign in"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePassword("signUp")}
                      disabled={!email.trim() || password.length < 8 || busy}
                      className="flex-1 cursor-pointer rounded-[4px] border border-border-subtle py-2.5 text-sm font-medium text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {state === "signUp" ? "Creating account…" : "Create account"}
                    </button>
                  </div>
                ) : null}
                {showPassword && resendEnabled && <button
                  type="button"
                  disabled={busy}
                  onClick={() => { setPassword(""); setShowPasswordOverride(false); setProblem(null); setState("idle"); }}
                  className="min-h-11 text-[13px] text-text-secondary underline"
                >Use a magic link instead</button>}
              </form>

              {isDev && anonAuthEnabled ? (
                <button
                  type="button"
                  onClick={() => void attempt("anonymous", () => signIn("anonymous"))}
                  disabled={busy}
                  className="w-full min-h-11 text-[13px] text-text-secondary transition-colors hover:text-text-primary"
                >
                  Continue as a local user
                </button>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <div className="mt-6 max-w-[360px] text-center text-[13px] leading-normal text-text-secondary">
        <p>
          By creating an account, you accept the{" "}
          <a href="/terms" target="_blank" rel="noopener" className="shell-focus rounded-md underline underline-offset-4">terms</a>. Read the{" "}
          <a href="/privacy" target="_blank" rel="noopener" className="shell-focus rounded-md underline underline-offset-4">privacy policy</a>.
        </p>
        <SendFeedback screen="signIn" />
      </div>
    </div>
  );
}
