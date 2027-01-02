// The app's own code, in the pieces its bundler cut it into. Each runs when the app first asks for it. One the page
// didn't come with is sent for, and the app shows what it always shows while it loads.
import type { Scope } from "./browser";

type Module = { exports: unknown };
type Require = ((path: string) => unknown) & { later(name: string): Promise<void> };
type Run = (module: Module, exports: unknown, require: Require, ...scope: Scope) => void;

/** React keeps a loading state it just showed for a third of a second, even when the code behind it is already here. */
const REVEAL = 500;

export function pieces(scope: Scope, send: (names: string[]) => void) {
  const here = new Map<string, Run>();
  const uses = new Map<string, string[]>();
  const made = new Map<string, Module>();
  const waiting = new Map<() => void, string[]>();
  const lost = new Set<string>();
  let until = 0;
  const wanted = () => [...new Set([...waiting.values()].flat())].filter((it) => !here.has(it) && !lost.has(it));

  const missing = (name: string, seen = new Set<string>()): string[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    return [...(here.has(name) ? [] : [name]), ...(uses.get(name) ?? []).flatMap((it) => missing(it, seen))];
  };
  const require = ((path: string) => {
    const name = path.replace(/^\.\//, "");
    const was = made.get(name);
    if (was) return was.exports;
    const run = here.get(name);
    // A library looks for an optional package this way, and catches what comes back.
    if (!run) throw Object.assign(new Error(`Cannot find module '${path}'`), { code: "MODULE_NOT_FOUND" });
    const now: Module = { exports: {} };
    made.set(name, now);
    try {
      run(now, now.exports, require, ...scope);
    } catch (error) {
      made.delete(name);
      throw error;
    }
    return now.exports;
  }) as Require;
  require.later = (name) => {
    const names = missing(name);
    until = performance.now() + REVEAL;
    if (!names.length) return Promise.resolve();
    return new Promise((done) => {
      waiting.set(done, names);
      send(names.filter((it) => !lost.has(it)));
    });
  };

  return {
    /** What the page's own scripts call. */
    page: Object.freeze({
      add(name: string, needs: string[], run: Run) {
        uses.set(name, needs);
        here.set(name, run);
      },
      /** Pieces the page came without, and what each of them needs. */
      expect(rest: Record<string, string[]>) {
        for (const [name, needs] of Object.entries(rest)) uses.set(name, needs);
      },
      run: (name: string) => void require(name),
    }),
    wanted,
    /** Whether something the app asked for may not be on screen yet. */
    busy: () => wanted().length > 0 || performance.now() < until,
    /** The answer for these names. What still isn't here by now won't come. */
    arrived(names: string[]) {
      for (const name of names) if (!here.has(name)) lost.add(name);
      for (const [done, all] of waiting) {
        if (!all.every((it) => here.has(it))) continue;
        waiting.delete(done);
        until = Math.max(until, performance.now() + 100);
        done();
      }
    },
  };
}
