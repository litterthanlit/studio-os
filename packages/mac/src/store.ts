import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PANEL, ZOOMS, type AgentId, type Recent } from "./shared";

export type Rectangle = { x: number; y: number; width: number; height: number };
export type Kept = {
  recent: Recent[];
  agent: AgentId | null;
  /** The folders the person has let run, each with the plan they said yes to. */
  trusted: Record<string, string>;
  panel: number;
  zoom?: number;
  bounds?: Rectangle;
  addresses: Record<string, string>;
  /** The first run has been seen through. */
  welcomed?: true;
  /** The app that was open, which opens again when Studio starts. */
  last?: string;
};

const RECENT = 8;

const object = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function recents(value: unknown): Recent[] {
  const found = new Map<string, Recent>();
  for (const entry of list(value)) {
    const { folder, name } = object(entry);
    if (typeof folder === "string" && typeof name === "string" && !found.has(folder)) found.set(folder, { folder, name });
  }
  return [...found.values()].slice(0, RECENT);
}

function rectangle(value: unknown): Rectangle | undefined {
  const { x, y, width, height } = object(value);
  return number(x) && number(y) && number(width) && number(height) && width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** Older versions kept `trusted` as a list with no plan in it, which reads as nothing here, so those folders ask once more. */
const texts = (value: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(object(value)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));

function checked(value: unknown): Kept {
  const { recent, agent, trusted, panel, zoom, bounds, addresses, welcomed, last } = object(value);
  const window = rectangle(bounds);
  return {
    recent: recents(recent),
    agent: agent === "claude" || agent === "codex" || agent === "cursor" ? agent : null,
    trusted: texts(trusted),
    panel: number(panel) && panel >= PANEL.min ? panel : PANEL.start,
    // Left out at 100%.
    ...(number(zoom) && zoom > 1 && ZOOMS.includes(zoom) && { zoom }),
    ...(window && { bounds: window }),
    ...(welcomed === true && { welcomed }),
    ...(typeof last === "string" && last && { last }),
    addresses: texts(addresses),
  };
}

function read(file: string): Kept {
  try {
    return checked(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return checked(null);
  }
}

export class Store {
  private current: Kept;

  constructor(private readonly file: string) {
    this.current = read(file);
  }

  get kept(): Kept { return this.current; }

  change(part: Partial<Kept>): void {
    this.current = checked({ ...this.current, ...part });
    const beside = `${this.file}.${process.pid}`;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      rmSync(beside, { force: true });
      writeFileSync(beside, JSON.stringify(this.current), { mode: 0o600 });
      renameSync(beside, this.file);
    } catch {
      // A full or locked disk loses what was remembered, which is no reason to end the app.
    }
  }
}
