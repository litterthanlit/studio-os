import type { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { extractPayloadRecord, type BrainstormOptionModel } from "./types";

export type SavedOptionPick = {
  directionId: string;
  pickedOptionMessageId: string;
  optionId: string;
  revision: number;
  label?: string;
  title?: string;
};

type Host = Pick<App, "getHostCapabilities" | "callServerTool" | "sendMessage">;

export function hasSavedPickFields(value: Record<string, unknown>): value is SavedOptionPick {
  return typeof value.directionId === "string" && !!value.directionId.trim() &&
    typeof value.pickedOptionMessageId === "string" && !!value.pickedOptionMessageId.trim() &&
    typeof value.optionId === "string" && !!value.optionId.trim() &&
    typeof value.revision === "number" && Number.isSafeInteger(value.revision) && value.revision >= 0;
}

/** One picker per mounted canvas. A new payload or newer pick invalidates in-flight replies. */
export class OptionPicker {
  private request = 0;
  private projectId: string | null = null;
  private revision = 0;
  private readonly notified = new Map<string, number>();

  open(projectId: string | null, revision: number | null) {
    this.request++;
    this.revision = Math.max(this.projectId === projectId ? this.revision : 0, revision ?? 0);
    this.projectId = projectId;
  }

  cancel() {
    this.request++;
  }

  // Advance only across our own adjacent annotation write. A gap means
  // someone else edited the canvas and the builder must refresh before picking.
  noteAnnotation(result: unknown) {
    const { data } = extractPayloadRecord(result);
    if (data.ok === true && data.persisted === true && data.projectId === this.projectId &&
        data.revision === this.revision + 1) this.revision++;
  }

  async save(app: Host | null, option: BrainstormOptionModel): Promise<SavedOptionPick | null | undefined> {
    const request = ++this.request;
    const projectId = this.projectId;
    const { directionId, optionMessageId: pickedOptionMessageId, id: optionId } = option;
    try {
      if (!app?.getHostCapabilities()?.serverTools || !projectId || !pickedOptionMessageId) return null;
      const result = await app.callServerTool({
        name: "app_pick_brainstorm_option",
        arguments: { projectId, directionId, pickedOptionMessageId, optionId, expectedRevision: this.revision },
      });
      if (request !== this.request) return undefined;
      const { data } = extractPayloadRecord(result);
      if (
        result.isError || data.ok !== true || data.projectId !== projectId || data.error ||
        (data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length > 0)) ||
        (data.persisted !== true && data.unchanged !== true) ||
        !data.savedPick || typeof data.savedPick !== "object"
      ) return null;

      const pick = { ...data.savedPick, revision: data.revision };
      if (
        !hasSavedPickFields(pick) || pick.revision < this.revision ||
        pick.directionId !== directionId || pick.pickedOptionMessageId !== pickedOptionMessageId ||
        pick.optionId !== optionId
      ) return null;

      const confirmed = { ...pick, label: option.label, title: option.title };
      this.confirm(app, confirmed);
      return confirmed;
    } catch {
      return request === this.request ? null : undefined;
    }
  }

  // The trusted live frame calls this only after its own successful save.
  confirm(app: Host | null, pick: SavedOptionPick) {
    if (!app || !this.projectId || pick.revision < this.revision) return;
    this.revision = pick.revision;
    const key = JSON.stringify([this.projectId, pick.directionId]);
    if ((this.notified.get(key) ?? -1) >= pick.revision) return;
    void this.notify(app, key, pick);
  }

  private async notify(app: Host, key: string, pick: SavedOptionPick) {
    if (!app.getHostCapabilities()?.message) return;
    this.notified.set(key, pick.revision);
    const summary = pick.label && pick.title
      ? `${pick.label} (${pick.title})`
      : pick.title || pick.label || pick.optionId;
    const text = `I picked brainstorm option ${summary} for direction ${pick.directionId} (option ${pick.optionId}, round ${pick.pickedOptionMessageId}, project ${this.projectId}, revision ${pick.revision}).`;
    try {
      await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
    } catch {
      // The selection remains saved even if the host cannot relay it.
      if (this.notified.get(key) === pick.revision) this.notified.delete(key);
    }
  }
}
