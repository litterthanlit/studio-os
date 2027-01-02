import { CloudError } from "../../edits";
import type { Manifest, Tree } from "../locked";
import { refusals } from "../refusals";

/** What one name leads to: another package, or a folder of the repository. */
export type Target = { id: string } | { folder: string };
export type Locked = Manifest & {
  integrity?: string; yarnChecksum?: string; os?: string[]; cpu?: string[]; libc?: string[];
  needs: Map<string, Target>;
  /** Names it takes from whoever asks for it. pnpm has already put those among its needs. */
  peers?: string[];
};
export type Graph = {
  /** What each folder of the repository asks for. "" is where the lockfile is. */
  folders: Map<string, Map<string, Target>>;
  packages: Map<string, Locked>;
};

/** `key` tells copies apart. `ids` are all the packages that went into it. */
type Want = { target: Target; key: string; ids: Set<string> };
type Named = { name: string; want: Want };
const keyOf = (target: Target) => "id" in target ? target.id : "folder:" + target.folder;
const plain = (target: Target): Want => ({ target, key: keyOf(target), ids: new Set([keyOf(target)]) });
/** More places than any real app fills. Packages that need each other in a circle could go on for ever. */
const MOST = 40_000;

/**
 * Gives every package a place where Node finds the right version of everything it asks for, as high up as that allows.
 * pnpm and Yarn only write down who needs what. The app goes first, so it gets the shared places.
 */
export function hoist({ folders, packages }: Graph, home: string): Tree {
  const tree: Tree = Object.create(null);
  let places = 0;
  const short = new Map<string, string>();
  /** What is installed at each level, and the names that something below found above it. Those can't be used there any more. */
  const at = new Map<string, Map<string, string>>(), passed = new Map<string, Set<string>>();
  const levels = (from: string) => {
    const list = [from];
    while (from) {
      const end = from.lastIndexOf("/node_modules/");
      list.push(from = end < 0 ? "" : from.slice(0, end));
    }
    return list;
  };

  const wantsOf = (it: Locked, own?: Named, asker?: Partial<Named> & { wants: Map<string, Want> }) => {
    const wants = new Map<string, Want>(), given = new Map<string, Want>();
    for (const [name, target] of it.needs) wants.set(name, plain(target));
    for (const name of it.peers ?? []) {
      const want = asker?.wants.get(name) ?? (asker?.name === name ? asker.want : undefined);
      if (want && !wants.has(name)) given.set(name, want);
    }
    // The package that asks can be a peer of what it asks for.
    if (own && !wants.has(own.name) && !given.has(own.name)) given.set(own.name, own.want);
    const asked = [...wants].map(([name, want]) => [name, withPeers(name, want, wants, given)] as const);
    for (const name of it.peers ?? []) if (given.has(name)) wants.set(name, given.get(name)!);
    for (const [name, want] of asked) wants.set(name, want);
    return wants;
  };
  const peersOf = ({ target }: Want) => "id" in target ? packages.get(target.id)?.peers ?? [] : [];
  /** Two copies of a package are different packages when anything they reach through their peers is different. */
  const withPeers = (name: string, want: Want, wants: Map<string, Want>, given: Map<string, Want>): Want => {
    if (!peersOf(want).length) return want;
    const beside = new Map([[name, want]]), above = new Map<string, Want | undefined>();
    for (const it of beside.values()) for (const peer of peersOf(it)) {
      const found = wants.get(peer);
      if (found) beside.set(peer, found);
      else above.set(peer, given.get(peer));
    }
    const ids = new Set([...beside.values()].map(it => it.key));
    const parts = [...beside].map(([peer, it]) => peer + "=" + it.key);
    for (const [peer, it] of above) {
      // Packages that need each other in a circle would otherwise get a longer key every time round.
      const part = it && [...it.ids].some(id => ids.has(id)) ? plain(it.target) : it;
      parts.push(peer + "=" + (part?.key ?? ""));
      for (const id of part?.ids ?? []) ids.add(id);
    }
    const text = want.key + "|" + parts.sort().join("|");
    if (!short.has(text)) short.set(text, want.key + "#" + short.size);
    return { target: want.target, key: short.get(text)!, ids };
  };

  /** What a package shares with the one that asks for it. pnpm lists a peer among the needs, already decided. */
  const shared = (want: Want, wants: Map<string, Want>) => {
    const it = "id" in want.target ? packages.get(want.target.id) : undefined;
    return [...it?.peers ?? [], ...Object.keys(it?.peerDependencies ?? {}).filter(name => {
      const own = it!.needs.get(name);
      return own && wants.get(name)?.key === keyOf(own);
    })];
  };
  /** A package comes after its peers, because it can't go above the copy of them that its asker uses. */
  const peersFirst = (wants: Map<string, Want>) => {
    const order = new Set<string>(), seen = new Set<string>();
    const visit = (name: string) => {
      const want = wants.get(name);
      if (!want || seen.has(name)) return;
      seen.add(name);
      for (const peer of shared(want, wants)) visit(peer);
      order.add(name);
    };
    for (const name of wants.keys()) visit(name);
    return [...order].map(name => [name, wants.get(name)!] as const);
  };

  const queue: { path: string; name?: string; want?: Want; wants: Map<string, Want> }[] = [];
  const seen = new Set<string>();
  const enter = (folder: string) => {
    const needs = folders.get(folder);
    if (!needs || seen.has(folder)) return;
    seen.add(folder);
    queue.push({ path: folder, wants: wantsOf({ needs }) });
  };
  const settle = () => {
    for (let it = queue.shift(); it; it = queue.shift()) {
      const { path: from, wants } = it;
      // Where this package or folder finds each name. Its own is in the level that holds it.
      const up = levels(from), heights = new Map(it.name ? [[it.name, 1]] : []);
      for (const [name, want] of peersFirst(wants)) {
        const highest = Math.min(up.length - 1, ...shared(want, wants).map(peer => heights.get(peer) ?? Infinity));
        let spot = -1, found = -1, free = true;
        for (let i = 0; i <= highest; i++) {
          const have = at.get(up[i])?.get(name);
          if (have !== undefined) {
            if (have === want.key) found = i;
            break;
          }
          free &&= !passed.get(up[i])?.has(name);
          if (free) spot = i;
        }
        const level = found >= 0 ? found : spot;
        // The top folder comes after the app, and may find a name taken.
        if (level < 0) continue;
        heights.set(name, level);
        for (const below of up.slice(0, level)) passed.set(below, (passed.get(below) ?? new Set()).add(name));
        if (found >= 0) continue;
        const place = up[level], path = (place ? place + "/" : "") + "node_modules/" + name;
        at.set(place, (at.get(place) ?? new Map()).set(name, want.key));
        if ("folder" in want.target) {
          tree[path] = { link: true, resolved: want.target.folder };
          enter(want.target.folder);
          continue;
        }
        const pkg = packages.get(want.target.id);
        // The lockfile asks for this one and doesn't have it. The hole keeps another version further up from standing in.
        if (!pkg) { tree[path] = null; continue; }
        if (++places > MOST) throw new CloudError(refusals.tooManyPackages, 413);
        const { needs, peers, ...entry } = pkg;
        tree[path] = entry;
        queue.push({ path, name, want, wants: wantsOf(pkg, { name, want }, it) });
      }
    }
  };
  enter(home);
  settle();
  enter("");
  settle();
  return tree;
}
