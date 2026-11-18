import { readFileSync } from "node:fs";
import path from "node:path";
import type { QaSession } from "./session";

/** Creates a project from the dashboard and opens its empty canvas. Returns the project slug. */
export async function createProject(session: QaSession, name: string): Promise<string> {
  const { page, baseUrl } = session;
  await page.goto(`${baseUrl}/projects`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("Project name").fill(name);
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/canvas\?project=/, { timeout: 30_000 });
  const scratch = page.getByRole("button", { name: "Start from scratch" });
  await scratch.waitFor({ state: "visible", timeout: 20_000 }).then(() => scratch.click()).catch(() => undefined);
  return new URL(page.url()).searchParams.get("project") ?? "";
}

/** Drops image files onto the canvas surface, the way a designer drags references in. */
export async function dropReferences(session: QaSession, files: string[]): Promise<void> {
  const payload = files.map((file) => ({
    name: path.basename(file),
    type: file.endsWith(".png") ? "image/png" : "image/jpeg",
    base64: readFileSync(file).toString("base64"),
  }));
  await session.page.locator('[data-canvas-surface="true"]').first().evaluate((surface, entries) => {
    const transfer = new DataTransfer();
    for (const entry of entries) {
      const bytes = Uint8Array.from(atob(entry.base64), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], entry.name, { type: entry.type }));
    }
    const rect = surface.getBoundingClientRect();
    const init = { dataTransfer: transfer, bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    surface.dispatchEvent(new DragEvent("dragenter", init));
    surface.dispatchEvent(new DragEvent("dragover", init));
    surface.dispatchEvent(new DragEvent("drop", init));
  }, payload);
}

export type EngineRun = {
  status?: string;
  step?: string;
  error?: string;
  result?: { json?: string; error?: string } & Record<string, unknown>;
} & Record<string, unknown>;

/**
 * Types a prompt into the Direction panel and presses Enter, then follows the engine run the
 * editor started until it ends. Returns the run row and its parsed result payload.
 */
export async function generateFromPrompt(session: QaSession, prompt: string, idleTimeoutMs = 330_000) {
  const { page } = session;
  const directionPanel = page.getByRole("button", { name: "Prompt — direction & generation" });
  const textarea = page.locator("#prompt-textarea");
  if (!(await textarea.isVisible().catch(() => false))) await directionPanel.click();
  await textarea.fill(prompt);

  const started = page.waitForResponse((response) => response.url().endsWith("/api/engine/runs") && response.request().method() === "POST", { timeout: 60_000 });
  await textarea.press("Enter");
  const response = await started;
  const { runId } = (await response.json()) as { runId: string };
  const { projectId } = JSON.parse(response.request().postData() ?? "{}") as { projectId: string };

  // Screen sets continue across invocations: give up only when the run row stops changing.
  let deadline = Date.now() + idleTimeoutMs;
  let lastUpdatedAt: unknown;
  let run: EngineRun = {};
  while (Date.now() < deadline) {
    const polled = await session.apiFetch<EngineRun>(`/api/engine/runs/${runId}?projectId=${encodeURIComponent(projectId)}`);
    run = polled.body;
    if (run.status === "complete" || run.status === "completed" || run.status === "partial" || run.status === "failed") break;
    if (run.updatedAt !== lastUpdatedAt) {
      lastUpdatedAt = run.updatedAt;
      deadline = Date.now() + idleTimeoutMs;
    }
    await page.waitForTimeout(4_000);
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = typeof run.result?.json === "string" ? JSON.parse(run.result.json) : (run.result ?? {});
  } catch {
    // keep the raw run
  }
  return { runId, projectId, run, payload };
}

/** Cmd/Ctrl+0: zoom the canvas to fit every artboard. */
export async function zoomToFit(session: QaSession): Promise<void> {
  const { page } = session;
  await page.locator('[data-canvas-surface="true"]').first().click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Control+0");
  await page.waitForTimeout(800);
}
