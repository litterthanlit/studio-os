import type { ReactNode } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { isConvexConfigured } from "@/lib/convex/is-configured";

export const metadata = { title: "Sign in — Studio OS" };

export default async function LoginLayout({ children }: { children: ReactNode }) {
  if (isConvexConfigured()) return children;

  // Match the server's runtime access policy, including when a production
  // installation requires authentication but has no working provider.
  await connection();
  const required = process.env.NODE_ENV === "production" && process.env.STUDIO_OS_REQUIRE_AUTH === "true";
  return (
    <main data-surface="shell" className="app-shell grid min-h-dvh place-items-center bg-shell-page p-5 text-shell-text">
      <section className="w-full max-w-[380px] rounded-card bg-shell-surface p-6 shadow-shell-panel">
        <Link href="/" className="shell-focus text-[13px] font-medium text-shell-secondary">Studio OS</Link>
        <h1 className="mt-5 text-[22px] font-medium tracking-[-0.02em]">
          {required ? "Sign-in is unavailable" : "Work in this browser"}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-shell-secondary">
          {required
            ? "This workspace requires sign-in. Ask the workspace owner to set up cloud authentication."
            : "Cloud sign-in and sync are unavailable here. Local projects stay in this browser on this device."}
        </p>
        <div className="mt-5 flex flex-col gap-2 text-sm font-medium">
          <Link
            href={required ? "/" : "/home"}
            className="shell-focus flex h-10 items-center justify-center rounded-[4px] bg-shell-text text-shell-surface hover:opacity-90"
          >
            {required ? "Back to Studio OS" : "Open local workspace"}
          </Link>
          {!required && (
            <Link
              href="/canvas?project=starter-canvas"
              className="shell-focus flex h-10 items-center justify-center rounded-[4px] text-shell-secondary hover:bg-shell-hover hover:text-shell-text"
            >
              Open starter canvas
            </Link>
          )}
        </div>
        {process.env.NODE_ENV === "development" && (
          <details className="mt-4 text-xs leading-relaxed text-shell-secondary">
            <summary className="cursor-pointer">Set up cloud sign-in</summary>
            <p className="mt-2">Set <code>NEXT_PUBLIC_CONVEX_URL</code> and the Convex Auth variables listed in <code>.env.example</code>, then restart the app.</p>
          </details>
        )}
      </section>
    </main>
  );
}
