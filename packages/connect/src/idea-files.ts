import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, ftruncateSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Problem } from "./problem";
import { sameCode } from "./same-code";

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
// Outside the folder that gets cleared, because the builder may answer another day.
const REVIEW = "review.json";
const MAX_FILES = 40;
const MAX_FILE = 1024 * 1024;
// The number that was there is always written out, so nothing has to be guessed when it goes back into the code.
const TUNED = /var\([\s_]*--tune-([a-z0-9-]+)[\s_]*,[\s_]*([^(),]*?)[\s_]*\)/g;

const COPIED = "If it came with a file copied from the app, another idea was in the app. Start from the copy under .studio-os/ideas/original/ then.";

const hash = (content: Buffer) => createHash("sha256").update(content).digest("hex");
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
  // Set by whatever started Studio, these would name another repo.
  execFileSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd: root, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined, GIT_NO_LAZY_FETCH: "1" }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });

const read = (at: string): Buffer | null => {
  try {
    return readFileSync(at);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code!)) return null;
    throw error;
  }
};

/**
 * What every file of the repo holds right now, to compare with later. Nothing for a file that isn't there, or that Git
 * ignores. Only files that differ from Git's own copy are read, and none of the repo's filters run.
 */
export function rememberFiles(root: string): (file: string) => Buffer | null {
  const list = (...args: string[]) => {
    try { return gitIn(root, ...args).toString().split("\0").filter(Boolean); } catch { return []; }
  };
  const blobs = new Map(list("ls-files", "-s", "-z").map((each) => { const [about, file] = each.split("\t"); return [file!, about!.split(" ")[1]!]; }));
  const held = new Map<string, Buffer | null>();
  for (const file of [...list("diff-files", "--name-only", "--relative", "-z"), ...list("ls-files", "-o", "--exclude-standard", "-z")]) {
    try {
      const at = placeOf(root, file);
      if ((statSync(at, { throwIfNoEntry: false })?.size ?? 0) <= MAX_FILE) held.set(file, read(at));
    } catch { /* Not a file an idea can change. */ }
  }
  return (file) => {
    if (held.has(file)) return held.get(file)!;
    try { return blobs.has(file) ? gitIn(root, "cat-file", "blob", blobs.get(file)!) : null; } catch { return null; }
  };
}

/**
 * Whether `idea` holds what the builder changed between `start` and `now`. An idea may also change lines beside theirs,
 * or a few lines of a longer part they wrote.
 */
export function holdsWork(start: Buffer | null, now: Buffer | null, idea: Buffer): boolean {
  if (!now) return !start;
  const lines = (content: Buffer | null) => Buffer.from((content ?? "").toString("latin1").replace(/\r\n/g, "\n"), "latin1");
  const [from, theirs, ours] = [start, now, idea].map(lines) as [Buffer, Buffer, Buffer];
  if (from.equals(theirs) || ours.equals(theirs)) return true;
  const folder = mkdtempSync(path.join(tmpdir(), "studio-os-"));
  try {
    const files = [["idea", ours], ["start", from], ["now", theirs]].map(([name, content]) => {
      const at = path.join(folder, name as string);
      writeFileSync(at, content!);
      return at;
    });
    const mark = 60;
    let merged: string;
    try {
      merged = gitIn(folder, "merge-file", "-p", "--diff3", `--marker-size=${mark}`, ...files).toString("latin1");
    } catch (error) {
      // It ends with the number of places where both changed the same lines, and with 255 when it can't compare them.
      const { status, stdout } = error as { status?: number; stdout?: Buffer };
      if (!status || status > 127 || !stdout) return false;
      merged = stdout.toString("latin1");
    }
    let whole = true;
    const [open, was, middle, close] = ["<", "\\|", "=", ">"].map((each) => `${each}{${mark}}[^\\n]*\\n`);
    const place = new RegExp(`^${open}([^]*?)^${was}([^]*?)^${middle}([^]*?)^${close!.replace(/\\n$/, "\\n?")}`, "gm");
    const kept = merged.replace(place, (_, mine: string, before: string, their: string) => {
      const count = (text: string) => {
        const all = new Map<string, number>();
        for (const each of text.split("\n").map((one) => one.trim()).filter((one) => /\w/.test(one))) all.set(each, (all.get(each) ?? 0) + 1);
        return all;
      };
      const [here, old, next] = [mine, before, their].map(count) as [Map<string, number>, Map<string, number>, Map<string, number>];
      let [added, found] = [0, 0];
      for (const [each, n] of next) {
        const more = n - (old.get(each) ?? 0);
        if (more <= 0) continue;
        added += more;
        found += Math.max(0, Math.min(more, (here.get(each) ?? 0) - (old.get(each) ?? 0)));
      }
      const stillThere = [...old].some(([each, n]) => n > (next.get(each) ?? 0) && (here.get(each) ?? 0) > (next.get(each) ?? 0));
      if (stillThere || added - found > Math.floor(added / 4)) whole = false;
      return mine;
    });
    // Where only the builder changed something, the merge has their version.
    return whole && kept.replace(/\n$/, "") === ours.toString("latin1").replace(/\n$/, "");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Where a file of Studio's own is. A repo can bring links under these names, or notes that name a place outside. Through either, Studio would change files anywhere. */
function ownPlace(root: string, inside: string): string {
  let at = path.join(root, ".studio-os");
  for (const part of ["", ...inside.split(/[\\/]/)]) {
    if (part === "..") throw new Problem("The .studio-os folder in this repo names a file outside it, so Studio won’t use it. Delete that folder, then try again.");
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

/** What a journal holds about one file: its bytes as they were, and the ones Studio wrote last. While a write is on its way, also the next ones. */
type Noted = { file: string; existed: boolean; held: boolean; last?: string; next?: string };

/**
 * A file that did not go back, and where its own content is now. That is empty if there was no such file before.
 * With neither `edited` nor `idea`, nobody can tell whose content it is, or Studio couldn't write it. Notes from an older Studio have neither.
 */
export type Left = {
  file: string; saved?: string;
  /** Someone edited it while an idea was in the app. */
  edited?: true;
  /** Nobody edited it. It stays because the rest of its idea does. This is the hash of what it holds, so a later edit shows. */
  idea?: string;
};

/** The names of these files by why they stayed. */
export const whyLeft = (left: Left[]) => {
  const names = (which: (each: Left) => unknown) => left.filter(which).map(({ file }) => file);
  return { edited: names(({ edited }) => edited), idea: names(({ idea }) => idea), unclear: names(({ edited, idea }) => !edited && !idea) };
};

/**
 * The repo's own files hold one version at a time: the builder's, or one idea.
 * What was there is saved before anything is written, so it comes back even if this program is killed.
 */
export class WorkingCopy {
  private before = new Map<string, Buffer | null>();
  /** What Studio wrote last in each file. Only these bytes, in this file, are Studio's to replace. */
  private last = new Map<string, Buffer | null>();
  /** Everything Studio ever wrote here, only to tell whether a commit caught some of it. */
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
    const found = this.look();
    const edited = found.filter(({ whose }) => whose === "theirs").map(({ file }) => file);
    if (edited.length) throw new Edited(edited);
    const changes = found.map((each) => ({ ...each, at: placeOf(this.root, each.file), next: files.get(each.file) ?? each.was })).filter(({ seen, next }) => !same(seen, next));
    if (!changes.length) return false;
    changes.forEach(({ next }) => { if (next) this.written.add(hash(next)); });
    // Until all of them are written, any of these can hold the last idea or the next one.
    this.held = new Set([...this.held, ...files.keys()]);
    this.note(new Map(changes.map(({ file, next }) => [file, next])));
    for (const { file, at, seen, next, whose } of changes) {
      if (whose === "formatted") this.copyAside(`replaced/${file}`, seen!);
      if (!this.write(at, next, seen)) throw new Edited([file]);
      this.last.set(file, next);
    }
    this.held = new Set(files.keys());
    this.note();
    return true;
  }

  /**
   * Puts everything back, and returns what did not go back. A file that someone else edited stays as it is.
   * If that file held an idea, all of the idea stays, because half of one can break the app.
   * `unclear` names files whose content can be an edit or Studio's own unfinished work.
   */
  restore(theirs: string[] = [], unclear: string[] = []): Left[] {
    const found = this.look().map((each) => (theirs.includes(each.file) ? { ...each, whose: "theirs" as const } : each));
    const stays = found.some(({ file, whose }) => whose === "theirs" && this.held.has(file));
    return found.flatMap(({ file, was, seen, whose }) => {
      const stay = (why: Pick<Left, "edited" | "idea"> = {}): Left[] => [{ file, ...(was ? { saved: this.keepAside(file, was) } : {}), ...why }];
      try {
        const at = placeOf(this.root, file);
        if (whose !== "theirs" && same(seen, was)) return [];
        if (whose === "formatted") this.copyAside(`replaced/${file}`, seen!);
        if (whose !== "theirs") {
          if (stays && this.held.has(file)) return stay({ idea: sign(seen) });
          // It only refuses when somebody saved the file just now.
          if (!this.write(at, was, seen)) return stay({ edited: true });
          this.last.set(file, was);
          return [];
        }
        // An idea that somebody committed is theirs, but its content is still Studio's.
        const known = !unclear.includes(file) && this.now(file) !== undefined && !(seen && this.written.has(hash(seen)));
        return stay(known ? { edited: true } : {});
      } catch { /* It can't be read or written. The others still go back. */ }
      return stay();
    });
  }

  /** What is in the repo now stays there. */
  forget(): Map<string, Buffer | null> {
    const { before } = this;
    this.before = new Map();
    this.last.clear();
    this.written.clear();
    this.held.clear();
    rmSync(this.journal, { force: true });
    return before;
  }

  /** Takes a kept idea back up, as if it had not been kept. */
  reopen(before: Map<string, Buffer | null>, kept: Files) {
    this.before = before;
    this.last = new Map(kept);
    this.held = new Set(kept.keys());
    kept.forEach((content) => this.written.add(hash(content)));
    this.note();
    // It was written a while ago, so no formatter is still busy with it.
    utimesSync(this.journal, 0, 0);
  }

  /** Someone emptied Studio's folder while an idea is in the app. What it needs to put things back is written there again. */
  noteAgain() {
    if (this.before.size && !existsSync(this.journal)) this.note();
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

  /**
   * Reads each file once and says whose it is. What gets replaced later has to be exactly the bytes that were judged here,
   * so a save that lands in between is never taken for Studio's own.
   */
  private look(): Array<{ file: string; was: Buffer | null; seen: Buffer | null; whose: "ours" | "formatted" | "theirs" }> {
    return [...this.before].map(([file, was]) => {
      const seen = this.now(file);
      if (seen === undefined) return { file, was, seen: null, whose: "theirs" };
      const ours = [was, ...(this.last.has(file) ? [this.last.get(file)!] : [])];
      if (ours.some((each) => same(seen, each))) return { file, was, seen, whose: "ours" };
      return { file, was, seen, whose: seen && ours.some((each) => each && this.reformatted(file, seen, each)) ? "formatted" : "theirs" };
    });
  }

  /** A formatter that goes over every change is not a person. It is quick, and what the file says stays exactly the same. */
  private reformatted(file: string, now: Buffer, wrote: Buffer): boolean {
    const [changed, noted] = [path.join(this.root, file), this.journal].map((at) => statSync(at, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    return changed! - noted! < 3000 && sameCode(file, now, wrote);
  }

  /**
   * Writes in place, as editors do. Some dev servers do not notice a file that was swapped for another.
   * Does nothing when the file no longer holds what was just seen in it, because then somebody saved it in between.
   */
  private write(at: string, content: Buffer | null, seen: Buffer | null): boolean {
    if (!content) {
      if (!same(read(at), seen)) return false;
      rmSync(at, { force: true });
      for (let folder = path.dirname(at); this.made.some((made) => `${folder}${path.sep}`.startsWith(`${made}${path.sep}`)); folder = path.dirname(folder)) {
        try { rmdirSync(folder); } catch { break; }
      }
      return true;
    }
    if (!seen) {
      const made = mkdirSync(path.dirname(at), { recursive: true });
      if (made) this.made.push(made);
      return this.create(at, content);
    }
    let open: number;
    try {
      open = openSync(at, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    try {
      const there = Buffer.alloc(fstatSync(open).size);
      if (readSync(open, there, 0, there.length, 0) !== there.length || !there.equals(seen)) return false;
      // Never emptied first, so an empty file always means that somebody emptied it.
      const fill = (bytes: Buffer) => {
        for (let done = 0; done < bytes.length;) done += writeSync(open, bytes, done, bytes.length - done, done);
        ftruncateSync(open, bytes.length);
      };
      try {
        fill(content);
      } catch (error) {
        // The disk is full. What was there still fits.
        fill(seen);
        throw error;
      }
      // Many editors save by putting a new file in this one's place. If that happened just now, theirs is there and this one is gone.
      return statSync(at, { throwIfNoEntry: false })?.ino === fstatSync(open).ino;
    } finally {
      closeSync(open);
    }
  }

  /** A new file is there all at once, and never in place of one that somebody made meanwhile. */
  private create(at: string, content: Buffer): boolean {
    const ready = ownPlace(this.root, "ideas/new");
    try {
      rmSync(ready, { force: true });
      writeFileSync(ready, content);
      linkSync(ready, at);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      // Not every disk has links between files.
      try { writeFileSync(at, content, { flag: "wx" }); } catch (again) {
        if ((again as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw again;
      }
    } finally {
      rmSync(ready, { force: true });
    }
    return true;
  }

  /** Studio's own files change in one step, so a crash never leaves half of one. */
  private save(file: string, content: Buffer) {
    const at = ownPlace(this.root, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(ownPlace(this.root, `${file}.next`), content);
    renameSync(`${at}.next`, at);
  }

  /** A copy of what the builder has in `file`, for when an idea with other words there is kept. */
  copyOriginal(file: string): void {
    const was = this.original(file);
    if (was) this.copyAside(`replaced/${file}`, was);
  }

  /** Never over something kept there earlier. */
  private copyAside(file: string, content: Buffer): string {
    for (let n = 1; ; n++) {
      const saved = `${BEFORE}/${file}${n > 1 ? `.${n}` : ""}`;
      const there = read(ownPlace(this.root, saved));
      if (there && !same(there, content)) continue;
      if (!there) this.save(saved, content);
      return `.studio-os/${saved}`;
    }
  }

  private keepAside(file: string, was: Buffer): string {
    try {
      return this.copyAside(file, was);
    } catch {
      // The disk is full. One rename needs no room, and takes all of them out of the folder that gets cleared.
      const originals = path.join(this.root, ".studio-os", ORIGINAL);
      this.rescued ??= `${BEFORE}-${Date.now().toString(36)}`;
      if (existsSync(originals)) renameSync(originals, path.join(this.root, ".studio-os", this.rescued));
      return `.studio-os/${this.rescued}/${file}`;
    }
  }

  /** The files that did not go back and that the builder has not decided about yet. */
  undecided(): Left[] {
    try {
      const all = JSON.parse(read(ownPlace(this.root, REVIEW))?.toString() ?? "[]") as Left[];
      return all.flatMap((each) => {
        const { file, saved, idea } = each;
        const was = saved ? this.aside(saved) : null;
        const now = this.now(file);
        if (now === undefined || (saved && !was) || same(now, was)) return [];
        return [idea && idea !== sign(now) ? { file, ...(saved ? { saved } : {}), edited: true as const } : each];
      });
    } catch {
      return [];
    }
  }

  /** The builder decides about these, today or another day. */
  askAbout(left: Left[]): Left[] {
    // The oldest version is the one from before all ideas.
    const before = this.undecided();
    const all = [...before, ...left.filter(({ file }) => !before.some((each) => each.file === file))];
    hide(this.root);
    this.save(REVIEW, Buffer.from(JSON.stringify(all)));
    return all;
  }

  /**
   * Leaves these files as they are, or puts back what they held before the ideas. Then it returns where the builder's version of
   * each is, and the files whose earlier version is no longer there.
   */
  decide(back: boolean, asked: Left[]): { saved: string[]; gone: string[] } {
    const [saved, gone]: [string[], string[]] = [[], []];
    for (const { file, saved: earlier } of back ? asked : []) {
      const was = earlier ? this.aside(earlier) : null;
      const seen = this.now(file);
      if ((earlier && !was) || seen === undefined) { gone.push(file); continue; }
      if (same(seen, was)) continue;
      if (seen) saved.push(this.copyAside(file, seen));
      if (!this.write(placeOf(this.root, file), was, seen)) throw new Edited([file]);
    }
    rmSync(ownPlace(this.root, REVIEW), { force: true });
    return { saved, gone };
  }

  private aside(saved: string): Buffer | null {
    const inside = path.posix.relative(".studio-os", saved);
    return /^before(-\w+)?\//.test(inside) ? read(ownPlace(this.root, inside)) : null;
  }

  private get journal() { return path.join(this.root, ".studio-os", JOURNAL); }

  private note(next = new Map<string, Buffer | null>()) {
    hide(this.root);
    const files = [...this.before].map(([file, was]): Noted => {
      const saved = `${ORIGINAL}/${file}`;
      if (was && !same(read(ownPlace(this.root, saved)), was)) this.save(saved, was);
      return {
        file, existed: Boolean(was), held: this.held.has(file),
        ...(this.last.has(file) ? { last: sign(this.last.get(file)!) } : {}), ...(next.has(file) ? { next: sign(next.get(file)!) } : {}),
      };
    });
    this.save(JOURNAL, Buffer.from(JSON.stringify({ files, written: [...this.written] })));
  }

  /** An earlier run may have been killed while an idea was in the repo. Returns nothing if there is nothing to put back. */
  recover(): { back: string[]; left: Left[] } | null {
    if (!existsSync(ownPlace(this.root, JOURNAL))) return null;
    let unclear: string[];
    try {
      const { files, written } = JSON.parse(readFileSync(this.journal, "utf8")) as { files: Noted[]; written: string[] };
      this.before = new Map(files.map(({ file, existed }) => [file, existed ? readFileSync(ownPlace(this.root, `${ORIGINAL}/${file}`)) : null]));
      this.held = new Set(files.filter(({ held }) => held).map(({ file }) => file));
      this.written = new Set(written);
      // Its bytes are not kept, so what is there now stands in for them when it is exactly that.
      for (const { file, last, next } of files) {
        const now = this.now(file);
        if (now !== undefined && [last, next].includes(sign(now))) this.last.set(file, now);
      }
      // Killed halfway through a write, Studio may have left half of an idea there. An older Studio did not note what it wrote last.
      unclear = files.filter(({ last, next }) => next || !last).map(({ file }) => file);
    } catch {
      throw new Problem("Studio stopped while an idea was in the app, and couldn’t read what to put back. The builder’s files as they were are in .studio-os/ideas/original. Compare them with the app’s files, put back what is missing, then delete .studio-os/ideas and run this again.");
    }
    const holding = [...this.before].filter(([file, was]) => { const now = this.now(file); return now === undefined || !same(now, was); }).map(([file]) => file);
    // Someone found the idea in their code since, and committed it. It is theirs now.
    const committed = holding.filter((file) => { const now = this.now(file); return now && same(now, this.lastCommit(file)); });
    const left = this.restore(committed, unclear);
    // The question comes first, so it is still asked if Studio stops right here.
    if (left.length) this.askAbout(left);
    this.forget();
    return holding.length ? { back: holding.filter((file) => !left.some((each) => each.file === file)), left } : null;
  }
}

const sign = (content: Buffer | null) => (content ? hash(content) : "none");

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
