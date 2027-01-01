import { getConvexErrorCode } from "@/lib/convex/convex-error";

export type PasswordFlow = "signIn" | "signUp";

export type PasswordErrorCode =
  | "PASSWORD_ACCOUNT_EXISTS"
  | "PASSWORD_MISMATCH"
  | "PASSWORD_SERVICE_TIMEOUT"
  | "PASSWORD_TOO_MANY_ATTEMPTS"
  | "PASSWORD_TOO_SHORT";

export type SignInProblem = { title: string; detail?: string };

/**
 * Turns the auth library's plain error text into a code. An unknown email and a wrong password share
 * one code, so neither the page nor the network response says which emails have accounts on Sign in.
 */
export function passwordErrorCode(message: string): PasswordErrorCode | null {
  if (/Function execution timed out/i.test(message)) return "PASSWORD_SERVICE_TIMEOUT";
  if (/too ?many ?failed ?attempts/i.test(message)) return "PASSWORD_TOO_MANY_ATTEMPTS";
  if (/InvalidSecret|InvalidAccountId|Invalid credentials/.test(message)) return "PASSWORD_MISMATCH";
  if (/Account .+ already exists/.test(message)) return "PASSWORD_ACCOUNT_EXISTS";
  if (/Invalid password/.test(message)) return "PASSWORD_TOO_SHORT";
  return null;
}

const retry = "Try again in a minute. If this keeps happening, choose Send feedback.";
const PROBLEMS: Record<PasswordErrorCode, SignInProblem> = {
  PASSWORD_SERVICE_TIMEOUT: {
    title: "Studio took too long to respond.",
    detail: retry,
  },
  // Create account with an existing email signs in when the password is right, so this always means it was wrong.
  PASSWORD_ACCOUNT_EXISTS: {
    title: "Wrong password. This email already has an account.",
    detail:
      "Type the password again, in case your browser filled in an old one. There’s no password reset yet, so if you’ve forgotten it, create a new account with a different email.",
  },
  PASSWORD_MISMATCH: {
    title: "That email and password don’t match.",
    detail: "Type both again, in case your browser filled in an old password. New here? Choose Create account.",
  },
  // The library allows 10 wrong passwords an hour and gives one try back every 6 minutes.
  PASSWORD_TOO_MANY_ATTEMPTS: {
    title: "Too many wrong passwords for this email.",
    detail: "Wait 10 minutes, then try again.",
  },
  PASSWORD_TOO_SHORT: { title: "Password must be at least 8 characters." },
};

export function describePasswordError(error: unknown, flow: PasswordFlow): SignInProblem {
  const code = getConvexErrorCode(error) ?? "";
  const known = code in PROBLEMS ? (code as PasswordErrorCode) : passwordErrorCode(error instanceof Error ? error.message : "");
  if (known) return PROBLEMS[known];
  return {
    title: flow === "signUp" ? "Couldn’t create your account." : "Couldn’t sign you in.",
    detail: retry,
  };
}
