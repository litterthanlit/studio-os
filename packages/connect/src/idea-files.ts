import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Problem } from "./problem";

/** A number in an idea that the builder can change by hand. The code reads it as `var(--tune-<id>, <start><unit>)`. */
export type Control = {
  id: string; name: string; unit: string; suffix?: string;
  min: number; max: number; step: number; start: number;
  more: string; less: string;
  /** Shows only once a press ends, such as how slowly something comes back. */
  afterRelease?: boolean;
};

export type Values = Record<string, number>;
export type Files = Map<string, Buffer>;

export type Idea = {
  title: string; summary: string;
  /** Set when the idea shows only while the thing is pressed or hovered. */
  state?: "pressed" | "hover";
  controls: Control[];
  files: Files;
};

// In Studio’s own folder.
const BEFORE = "before";
const ORIGINAL = "ideas/original";
const JOURNAL = "ideas/open.json";
const MAX_FILES = 40;
const MAX_FILE = 1024 * 1024;
// The number that was there is always written out, so nothing has to be guessed when it goes back into the code.
const TUNED = /var\([\s_]*--tune-([a-z0-9-]+)[\s_]*,[\s_]*([^(),]*?)[\s_]*\)/g;

const COPIED = "If it came with a file copied from the app, another idea was in the app. Start from the copy under .studio-os/ideas/original/ then.";

const hash = (content: Buffer) => createHash("sha256").update(content).digest("hex");
/** What stays the same when a formatter goes over a file. */
const loosely = (content: Buffer) => hash(Buffer.from(content.toString("latin1").toLowerCase().replace(/[\s'"`;,()]/g, ""), "latin1"));

/** Where a file of the repo is. Each file has one name here, so a link or a path that leaves the repo is refused, and so are Git's own files. */
function placeOf(root: string, file: string): string {
  const parts = file.split("/");
  const at = path.join(root, ...parts);
  if (/^(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/i.test(parts.at(-1)!)) throw new Problem(`An idea can’t change ${file}. Use only what the app already has.`);
  let real = at;
  while (!existsSync(real)) real = path.dirname(real);
  const inside = path.relative(root, real);
  if (path.relative(root, at) !== parts.join(path.sep) || parts.some((part) => /^(\.\.|\.git|node_modules)$/i.test(part)) || parts[0]!.toLowerCase() === ".studio-os" ||
      realpathSync.native(real) !== path.join(realpathSync.native(root), inside) || (real !== at && !statSync(real).isDirectory()) || lstatSync(at, { throwIfNoEntry: false })?.isFile() === false) {
    throw new Problem(`Studio can’t change ${file}. Use ordinary files inside the repo, by their own names.`);
  }
  return at;
}

/** Asks Git without running what a repo's own settings name. A folder can be opened before the builder said that its code may run. */
export const gitIn = (root: string, ...args: string[]): Buffer =>
  execFileSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });

const STYLES = /^[ \t]*import\s+(?:[\w$*\s{},]+?\sfrom\s+)?["'](\.{1,2}\/[^"'\n]+\.(?:css|scss|sass|less))["']/gm;

/** The stylesheets that these files of the repo import by a relative path, and that an idea could change. Three at most. */
export function stylesOf(root: string, files: string[]): string[] {
  const usable = (file: string) => {
    try {
      const found = statSync(placeOf(root, file));
      return found.isFile() && found.size <= MAX_FILE;
    } catch {
      return false;
    }
  };
  const named = files.filter(usable).flatMap((file) => [...readFileSync(path.join(root, file), "utf8").matchAll(STYLES)]
    .map(([, to]) => path.posix.join(path.posix.dirname(file), to!)));
  return [...new Set(named)].filter(usable).slice(0, 3);
}

const read = (at: string): Buffer | null => (existsSync(at) ? readFileSync(at) : null);

/** Where a file of Studio's own is. A repo can bring links under these names, and through one of those Studio would change files anywhere. */
function ownPlace(root: string, inside: string): string {
  let at = path.join(root, ".studio-os");
  for (const part of ["", ...inside.split(/[\\/]/)]) {
    at = path.join(at, part);
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Problem("The .studio-os folder in this repo holds a link to another place, so Studio won’t use it. Delete that folder, then try again.");
    }
  }
  return at;
}

/** Somebody else edited these files while an idea was in the app. */
export class Edited extends Problem {
  constructor(readonly files: string[]) { super(`${files.join(", ")} changed while an idea was showing.`); }
}

/** A file that did not go back, and where its own content is now. That is empty if there was no such file before. */
export type Left = { file: string; saved?: string };

/**
 * The repo's own files hold one version at a time: the builder's, or one idea.
 * What was there is saved before anything is written, so it comes back even if this program is killed.
 */
export class WorkingCopy {
  private before = new Map<string, Buffer | null>();
  /** Everything Studio ever wrote here. Content that is neither this nor the original belongs to someone else. */
  private written = new Set<string>();
  /** The files that may hold an idea now. */
  private held = new Set<string>();
  private made: string[] = [];
  private rescued?: string;

  constructor(readonly root: string) {}

  /** The builder's own version of a file, whatever is in the repo now. */
  original(file: string): Buffer | null {
    return this.before.has(file) ? this.before.get(file)! : read(placeOf(this.root, file));
  }

  /** Puts these files in place, and every other file back to what it was. Returns whether that changed anything. */
  put(files: Files): boolean {
    for (const file of files.keys()) this.before.set(file, this.original(file));
    const edited = this.edited();
    if (edited.length) throw new Edited(edited);
    const changes = [...this.before].map(([file, was]) => ({ file, at: placeOf(this.root, file), next: files.get(file) ?? was }))
      .filter(({ at, next }) => !same(read(at), next));
    if (!changes.length) return false;
    changes.forEach(({ next }) => { if (next) this.written.add(hash(next)).add(loosely(next)); });
    // Until all of them are written, any of these can hold the last idea or the next one.
    this.held = new Set([...this.held, ...files.keys()]);
    this.note();
    changes.forEach(({ at, next }) => this.write(at, next));
    this.held = new Set(files.keys());
    return true;
  }

  /**
   * Puts everything back, and returns what did not go back. A file that someone else edited stays as it is.
   * If that file held an idea, all of the idea stays, because half of one can break the app.
   */
  restore(theirs: string[] = []): Left[] {
    const edited = new Set([...this.edited(), ...theirs]);
    const stays = [...edited].some((file) => this.held.has(file));
    return [...this.before].flatMap(([file, was]) => {
      try {
        const at = placeOf(this.root, file);
        if (same(read(at), was)) return [];
        if (!edited.has(file) && !(stays && this.held.has(file))) {
          this.write(at, was);
          return [];
        }
      } catch { /* It can't be read or written. The others still go back. */ }
      return [{ file, ...(was ? { saved: this.keepAside(file, was) } : {}) }];
    });
  }

  /** What is in the repo now stays there. */
  forget(): Map<string, Buffer | null> {
    const { before } = this;
    this.before = new Map();
    this.written.clear();
    this.held.clear();
    rmSync(this.journal, { force: true });
    return before;
  }

  /** Takes a kept idea back up, as if it had not been kept. */
  reopen(before: Map<string, Buffer | null>, kept: Files) {
    this.before = before;
    this.held = new Set(kept.keys());
    kept.forEach((content) => this.written.add(hash(content)).add(loosely(content)));
    this.note();
  }

  /** Files whose last commit holds an idea that was only being tried. */
  committed(): string[] {
    return [...this.before].filter(([file, was]) => {
      const last = this.lastCommit(file);
      return last && this.written.has(hash(last)) && !same(last, was) && !same(last, this.now(file) ?? null);
    }).map(([file]) => file);
  }

  /** Read without Git's filters, because the repo's own settings choose which programs those run. */
  private lastCommit(file: string): Buffer | null {
    try {
      const last = gitIn(this.root, "cat-file", "blob", `HEAD:./${file}`);
      const here = this.now(file) ?? this.before.get(file);
      // Git can store other line endings than the file has.
      return here?.includes("\r\n") && !last.includes("\r\n") ? Buffer.from(last.toString("latin1").replace(/\n/g, "\r\n"), "latin1") : last;
    } catch {
      return null;
    }
  }

  /** Nothing at all when it is no longer an ordinary file. */
  private now(file: string): Buffer | null | undefined {
    try { return read(placeOf(this.root, file)); } catch { return undefined; }
  }

  private edited(): string[] {
    return [...this.before].filter(([file, was]) => {
      const now = this.now(file);
      if (now === undefined) return true;
      if (same(now, was) || !now) return !same(now, was);
      return !this.written.has(hash(now)) && !this.reformatted(file, now, was);
    }).map(([file]) => file);
  }

  /** A formatter that goes over every change is not a person. It is quick, and changes nothing that matters. */
  private reformatted(file: string, now: Buffer, was: Buffer | null): boolean {
    const [changed, wrote] = [path.join(this.root, file), this.journal].map((at) => statSync(at, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    const text = loosely(now);
    return changed! - wrote! < 3000 && (this.written.has(text) || Boolean(was && loosely(was) === text));
  }

  /** Writes in place, as editors do. Some dev servers do not notice a file that was swapped for another. */
  private write(at: string, content: Buffer | null) {
    if (content) {
      const made = mkdirSync(path.dirname(at), { recursive: true });
      if (made) this.made.push(made);
      return writeFileSync(at, content);
    }
    rmSync(at, { force: true });
    for (let folder = path.dirname(at); this.made.some((made) => `${folder}${path.sep}`.startsWith(`${made}${path.sep}`)); folder = path.dirname(folder)) {
      try { rmdirSync(folder); } catch { return; }
    }
  }

  /** Studio's own files change in one step, so a crash never leaves half of one. */
  private save(file: string, content: Buffer) {
    const at = ownPlace(this.root, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(ownPlace(this.root, `${file}.next`), content);
    renameSync(`${at}.next`, at);
  }

  /** Never over something kept there earlier. */
  private keepAside(file: string, was: Buffer): string {
    const originals = path.join(this.root, ".studio-os", ORIGINAL);
    try {
      for (let n = 1; ; n++) {
        const saved = `${BEFORE}/${file}${n > 1 ? `.${n}` : ""}`;
        const there = read(ownPlace(this.root, saved));
        if (!same(there, was)) {
          if (there) continue;
          this.save(saved, was);
        }
        return `.studio-os/${saved}`;
      }
    } catch {
      // The disk is full. One rename needs no room, and takes all of them out of the folder that gets cleared.
      this.rescued ??= `${BEFORE}-${Date.now().toString(36)}`;
      if (existsSync(originals)) renameSync(originals, path.join(this.root, ".studio-os", this.rescued));
      return `.studio-os/${this.rescued}/${file}`;
    }
  }

  private get journal() { return path.join(this.root, ".studio-os", JOURNAL); }

  private note() {
    hide(this.root);
    const files = [...this.before].map(([file, was]) => {
      const saved = `${ORIGINAL}/${file}`;
      if (was && !same(read(ownPlace(this.root, saved)), was)) this.save(saved, was);
      return { file, existed: Boolean(was), held: this.held.has(file) };
    });
    this.save(JOURNAL, Buffer.from(JSON.stringify({ files, written: [...this.written] })));
  }

  /** An earlier run may have been killed while an idea was in the repo. Returns nothing if there is nothing to put back. */
  recover(): { back: string[]; left: Left[] } | null {
    if (!existsSync(ownPlace(this.root, JOURNAL))) return null;
    try {
      const { files, written } = JSON.parse(readFileSync(this.journal, "utf8")) as { files: Array<{ file: string; existed: boolean; held: boolean }>; written: string[] };
      this.before = new Map(files.map(({ file, existed }) => [file, existed ? readFileSync(ownPlace(this.root, `${ORIGINAL}/${file}`)) : null]));
      this.held = new Set(files.filter(({ held }) => held).map(({ file }) => file));
      // Killed between emptying a file and filling it.
      this.written = new Set([...written, hash(Buffer.alloc(0))]);
    } catch {
      throw new Problem("Studio stopped while an idea was in the app, and couldn’t read what to put back. The builder’s files as they were are in .studio-os/ideas/original. Compare them with the app’s files, put back what is missing, then delete .studio-os/ideas and run this again.");
    }
    const holding = [...this.before].filter(([file, was]) => !same(this.now(file) ?? null, was)).map(([file]) => file);
    // Someone found the idea in their code since, and committed it. It is theirs now.
    const left = this.restore(holding.filter((file) => { const now = this.now(file); return now && same(now, this.lastCommit(file)); }));
    this.forget();
    return holding.length ? { back: holding.filter((file) => !left.some((each) => each.file === file)), left } : null;
  }
}

export const same = (a: Buffer | null, b: Buffer | null) => (a && b ? a.equals(b) : a === b);

const words = (value: unknown, limit: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "");

function controlsOf(value: unknown): Control[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 2) throw new Problem("controls takes up to two.");
  return value.map((raw) => {
    const { min, max, step, start } = raw ?? {};
    const id = words(raw?.id, 40);
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Problem("A control’s id takes lower-case letters, numbers and dashes.");
    if (![min, max, step, start].every(Number.isFinite) || step <= 0 || min >= max || start < min || start > max) {
      throw new Problem(`The control ${id} needs numbers for min, max, step and start, with start between min and max.`);
    }
    const unit = words(raw.unit, 4);
    if (!/^(%|[a-z]*)$/.test(unit)) throw new Problem(`The control ${id} needs a CSS unit, or an empty one.`);
    return {
      id, unit, min, max, step, start, name: words(raw.name, 20) || id, more: words(raw.more, 20) || "more", less: words(raw.less, 20) || "less",
      ...(raw.suffix ? { suffix: words(raw.suffix, 4) } : {}), ...(raw.afterRelease === true ? { afterRelease: true } : {}),
    };
  });
}

function filesIn(folder: string, inside = ""): string[] {
  return readdirSync(path.join(folder, inside), { withFileTypes: true }).flatMap((entry) => {
    const file = inside ? `${inside}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return filesIn(folder, file);
    if (!entry.isFile()) throw new Problem(`${file} is a link. Copy the file itself.`);
    return file === "idea.json" || entry.name === ".DS_Store" ? [] : [file];
  });
}

/** Reads one idea as the agent left it. Says what to fix when it cannot be used. */
export function readIdea(root: string, folder: string, untouched: (file: string, content: Buffer) => boolean): Idea {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path.join(folder, "idea.json"), "utf8"));
  } catch {
    throw new Problem("idea.json isn’t valid JSON.");
  }
  const title = words(raw?.title, 32);
  if (!title) throw new Problem("idea.json needs a title.");
  if (raw.state !== undefined && raw.state !== "pressed" && raw.state !== "hover") throw new Problem("state is “pressed”, “hover” or left out.");
  const controls = controlsOf(raw.controls);
  const names = filesIn(folder);
  if (names.length > MAX_FILES) throw new Problem(`An idea can change up to ${MAX_FILES} files.`);
  const files: Files = new Map();
  const used = new Set<string>();
  for (const file of names) {
    placeOf(root, file);
    if (lstatSync(path.join(folder, file)).size > MAX_FILE) throw new Problem(`${file} is too large.`);
    const content = readFileSync(path.join(folder, file));
    if (untouched(file, content)) continue;
    files.set(file, content);
    const text = content.toString("latin1");
    let tuned = 0;
    for (const [, id, was] of text.matchAll(TUNED)) {
      const control = controls.find((each) => each.id === id);
      if (!control) throw new Problem(`${file} reads --tune-${id}, which is not in this idea’s controls. List it there, two at most, or write the plain number. ${COPIED}`);
      if (Number.parseFloat(was!) !== control.start || was!.replace(/^[-+\d.]+/, "") !== control.unit) {
        throw new Problem(`In ${file}, write var(--tune-${id}, ${control.start}${control.unit}) so that it matches the control’s start. ${COPIED}`);
      }
      used.add(id!);
      tuned++;
    }
    if (tuned !== text.split("--tune-").length - 1) throw new Problem(`In ${file}, write each control as var(--tune-<id>, <number>), with the plain number it starts at.`);
  }
  const unused = controls.find(({ id }) => !used.has(id));
  if (unused) throw new Problem(`No file reads var(--tune-${unused.id}, ${unused.start}${unused.unit}).`);
  if (!files.size) throw new Problem("Its files are the same as the app’s.");
  return { title, summary: words(raw.summary, 160), ...(raw.state ? { state: raw.state } : {}), controls, files };
}

/** Only what the controls can take, on their own steps. */
export function tidy(controls: Control[], values: unknown): Values {
  const given = (values ?? {}) as Record<string, unknown>;
  return Object.fromEntries(controls.flatMap(({ id, min, max, step, start }) => {
    const value = given[id];
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value - start) < step / 2) return [];
    return [[id, Number(Math.min(max, Math.max(min, min + Math.round((value - min) / step) * step)).toFixed(4))]];
  }));
}

/** Writes the numbers the builder chose into the code. A number nobody touched goes back to exactly what was written there. */
export function settle({ files, controls }: Idea, values: Values): Files {
  return new Map([...files].map(([file, content]) => {
    // latin1 keeps every byte as it was, whatever the file's own encoding.
    const text = content.toString("latin1").replace(TUNED, (_, id: string, was: string) =>
      (values[id] === undefined ? was : `${values[id]}${controls.find((control) => control.id === id)!.unit}`));
    return [file, Buffer.from(text, "latin1")];
  }));
}

/** Studio's own folder in the repo ignores itself, so Git never lists it. */
function hide(root: string) {
  mkdirSync(ownPlace(root, "ideas"), { recursive: true });
  const ignore = ownPlace(root, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
}

export function openFolder(root: string, project: string): string {
  hide(root);
  writeFileSync(ownPlace(root, "ideas/project"), project);
  return path.join(root, ".studio-os", "ideas");
}

/** The project whose window tries ideas in this repo, or did when it was killed. */
export const projectIn = (root: string) => read(ownPlace(root, "ideas/project"))?.toString();

/**
 * The folder itself stays, with the file that hides it from Git, because an agent may still be writing in it.
 * Then some of it can't go yet. That never stops the builder's own files from going back, and it goes the next time.
 */
export function clearFolder(root: string, all = false) {
  const quietly = (work: () => void) => { try { work(); } catch { /* See above. */ } };
  quietly(() => {
    const ideas = ownPlace(root, "ideas");
    for (const entry of readdirSync(ideas)) if (all || entry !== "project") quietly(() => rmSync(path.join(ideas, entry), { recursive: true, force: true }));
    if (all) rmdirSync(ideas);
  });
}
