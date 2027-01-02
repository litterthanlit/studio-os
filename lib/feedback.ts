/** The report vocabulary is deliberately closed. Never accept page text or app identifiers. */
export const screens = {
  signIn: "Sign-in", projects: "Projects", import: "GitHub import", settings: "GitHub settings",
  canvas: "Canvas", editor: "Page editor",
} as const;
export const reasons = {
  failed: "Something didn’t work", stuck: "I couldn’t find the next step",
  wrong: "A change looks wrong", slow: "It took too long", helpful: "This worked well",
} as const;
export const errors = {
  none: "None detected", access: "Sign-in or access", conflict: "Newer changes",
  limit: "Usage limit", connection: "Connection lost", unavailable: "Service unavailable",
  missing: "Couldn’t open this page or project", problem: "An error was shown",
} as const;
/** How long Studio keeps a report. The data page tells testers this number. */
export const reportDays = 90;
export type Screen = keyof typeof screens;
export type Issue = { error: keyof typeof errors; trace?: string };
export const tracePattern = /^err_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const recent = new Map<Screen, { issue: Issue; time: number }>();

export function clearIssue(screen: Screen) {
  recent.delete(screen);
}

export function rememberResponse(screen: Screen, response: Response) {
  if (response.ok) return;
  const { status } = response;
  const error = status === 401 || status === 403 ? "access" : status === 409 ? "conflict" :
    status === 429 ? "limit" : status === 404 || status === 422 ? "missing" :
    status >= 500 ? "unavailable" : "problem";
  const trace = response.headers?.get("x-studio-error-id");
  const issue: Issue = { error };
  if (trace && tracePattern.test(trace)) issue.trace = trace;
  recent.set(screen, { issue, time: Date.now() });
}

/** Read only when the tester opens the dialog. No local or session storage. */
export function currentIssue(screen: Screen, visibleError = false): Issue {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { error: "connection" };
  const last = recent.get(screen);
  if (last && Date.now() - last.time < 120_000) return last.issue;
  if (visibleError) return { error: screen === "signIn" ? "access" : "problem" };
  return { error: "none" };
}
