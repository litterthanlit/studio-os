"use client";

import { useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth } from "convex/react";
import { LockKeyhole, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BuildFrame } from "@/lib/cloud/built/BuildFrame";
import styles from "./viewer.module.css";

type View = {
  projectId: string;
  sessionId: string;
  width?: 390 | 1280;
  theme?: "light" | "dark";
};
type Build = {
  repo: string;
  sha: string;
  entry: string;
  files: { path: string; data: string }[];
};

function Notice({ children }: { children: ReactNode }) {
  return <main className={styles.notice}><div role="status">{children}</div></main>;
}

function SignIn({ projectId, sessionId, theme, width }: View) {
  const params = new URLSearchParams({ p: projectId, s: sessionId });
  if (width) params.set("width", String(width));
  if (theme) params.set("theme", theme);
  const next = "/cloud/build?" + params;
  return <Notice>Only the owner can view this preview.
    <a href={"/auth/login?next=" + encodeURIComponent(next)}>Sign in to Studio</a>
  </Notice>;
}

// Convex replaces the token on every visit and every hour. Only a different account should reset the preview.
function account(token: string) {
  try { return String(JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub); }
  catch { return token; }
}

export function BuildViewer(view: View) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const token = useAuthToken();
  if (isLoading) return <Notice>Checking access…</Notice>;
  if (!isAuthenticated || !token) return <SignIn {...view} />;
  // Drop both the iframe and its bytes on sign-out, account or locator changes.
  return <OwnerPreview key={JSON.stringify([view.projectId, view.sessionId, account(token)])} {...view} token={token} />;
}

function OwnerPreview({ token, ...view }: View & { token: string }) {
  const { projectId, sessionId } = view;
  const [result, setResult] = useState<Build | { refused: string } | "unavailable" | "failed">();
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(token);
  useEffect(() => { latest.current = token; }, [token]);
  useEffect(() => {
    const controller = new AbortController();
    const used = latest.current;
    async function read() {
      const response = await fetch("/api/cloud/build", {
        method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", signal: controller.signal,
        headers: { Authorization: "Bearer " + used, "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, sessionId }),
      });
      if (response.status === 401) return { refused: used };
      if ([403, 404, 409, 422].includes(response.status)) return "unavailable";
      if (!response.ok) return "failed";
      const build: Build = await response.json();
      return build.files?.length ? build : "failed";
    }
    void read().then(value => {
      if (!controller.signal.aborted) setResult(value);
    }).catch(() => {
      if (!controller.signal.aborted) setResult("failed");
    });
    return () => controller.abort();
  }, [projectId, sessionId, attempt]);

  const refused = typeof result === "object" && "refused" in result;
  // The token expired in flight. Convex has since replaced it, so the owner is still signed in.
  if (refused && result.refused !== token) {
    setResult(undefined);
    setAttempt(n => n + 1);
  }

  if (!result) return <Notice>Opening your preview…</Notice>;
  if (refused) return <SignIn {...view} />;
  if (result === "unavailable") return <Notice>
    This preview isn’t available to this account. Check the project and GitHub connection.
    <a href="/home">View projects</a>
  </Notice>;
  if (result === "failed") return <Notice>
    Studio couldn’t load this preview. Check your connection and try again.
    <button onClick={() => { setResult(undefined); setAttempt(n => n + 1); }}>Try again</button>
  </Notice>;
  return <Preview key={JSON.stringify([view.width, view.theme])} build={result} view={view} />;
}

function Preview({ build, view }: { build: Build; view: View }) {
  const [width, setWidth] = useState(view.width);
  const [theme, setTheme] = useState(() => view.theme ??
    (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const [size, setSize] = useState<{ width: number; height: number }>();
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([box]) => setSize({
      width: Math.round(box.contentRect.width), height: Math.round(box.contentRect.height),
    }));
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, []);

  const target = width ?? size?.width;
  const scale = target && size ? Math.min(1, size.width / target) : 1;
  const alternate = theme === "light" ? "dark" : "light";
  const revision = build.sha.slice(0, 8);
  return <main className={`editor-shell ${styles.viewer}`} data-editor-theme={theme}>
    <header>
      <LockKeyhole size={16} aria-label="Owner only" />
      <div className={styles.source} title={`${build.repo} · ${revision} · ${build.entry}`}>
        <span>Preview · {revision}</span>
        <h1>{build.repo.split("/").pop()}</h1>
      </div>
      <div className={styles.widths} role="group" aria-label="Preview width in pixels">
        {([undefined, 390, 1280] as const).map(w =>
          <button key={w ?? "auto"} aria-pressed={w === width} onClick={() => setWidth(w)}>
            {w ?? "Auto"}
          </button>)}
      </div>
      <button aria-label={"Switch to " + alternate} title={"Switch to " + alternate} onClick={() => setTheme(alternate)}>
        {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
      </button>
    </header>
    <div ref={stage} className={styles.stage} data-testid="built-stage">
      {size && !!target && size.height > 0 && scale > 0 &&
        <div className={styles.surface} style={{ width: target, height: Math.floor(size.height / scale),
          transform: `scale(${scale})` }}>
          <BuildFrame files={build.files} theme={theme} width={target} />
        </div>}
    </div>
  </main>;
}
