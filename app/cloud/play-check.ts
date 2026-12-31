import { useEffect, useState } from "react";

const answers = new Map<string, Promise<string | undefined>>();
let queue: Promise<unknown> = Promise.resolve();

/** Resolves to the reason Play can't open this version of the app, if there is one. */
function check(projectId: string, key: string, token: string) {
  const known = answers.get(key);
  if (known) return known;
  const answer = queue.then(async () => {
    // Only a yes outlives the page. A reason may be out of date after Studio is updated.
    if (sessionStorage.getItem(key)) return;
    const response = await fetch("/api/cloud", {
      method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ projectId, action: "check", taskId: crypto.randomUUID() }),
    });
    // Read every answer. The browser holds the connection open for one that is left unread.
    const result: { playable: boolean; reason?: string } = await response.json();
    if (!response.ok) throw new Error("Unavailable");
    if (!result.playable) return result.reason;
    sessionStorage.setItem(key, "1");
  });
  answers.set(key, answer);
  // Each check reads a whole repository, so a page full of projects takes turns.
  queue = answer.catch(() => answers.delete(key));
  return answer;
}

/** Why Play can't open this app, or nothing while that is unknown. The launch checks again. */
export function usePlayCheck(projectId: string | undefined, version: string | undefined, token: string | null | undefined) {
  const [blocked, setBlocked] = useState<{ key: string; reason: string }>();
  const key = projectId && version ? `studio-play:${projectId}:${version}` : "";
  useEffect(() => {
    if (!projectId || !key || !token) return;
    let current = true;
    check(projectId, key, token).then(reason => {
      if (current && reason) setBlocked({ key, reason });
    }, () => {});
    return () => { current = false; };
  }, [projectId, key, token]);
  return blocked?.key === key ? blocked.reason : undefined;
}
