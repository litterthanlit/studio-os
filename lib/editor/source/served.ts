// An app's site sends the files in its public folder along with its code. A sealed page can't ask for any, so it brings
// the ones its code and styles name.
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { imageSize } from "image-size";

export const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".ico": "image/x-icon", ".bmp": "image/bmp", ".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf" };
const typeOf = (path: string) => TYPES[extname(path).toLowerCase()];

/** What a page may weigh zipped when it is saved, and when four are sent together. Both leave some of what
 *  convex/editorDesigns.ts and cloud/session.ts allow. So does how long it may be written out, for cloud/runner/editor.ts. */
const SAVED = 1_650_000, ONE_OF_FOUR = 700_000, LONGEST = 5_300_000;
/** Keep compares two builds of a page. A few letters more in one of them mustn't cost it a picture. */
const STEP = 250_000;
/** The bytes of files that fit in a page with everything else that is in it. */
function roomIn(page: string, saved: boolean) {
  const left = Math.min((saved ? SAVED : ONE_OF_FOUR) - gzipSync(page, { level: 1 }).length, (LONGEST - Buffer.byteLength(JSON.stringify(page))) * 0.75);
  return Math.max(0, Math.floor(left / STEP) * STEP);
}

const ENDING = `\\.(?:${Object.keys(TYPES).map((it) => it.slice(1)).join("|")})(?![\\w.-])`, LAST = new RegExp(ENDING + "$", "i");
const WORD = new RegExp(`(?<=["'\`}\\s(,\\\\])[^"'\`{}\\s()\\\\,]*${ENDING}`, "gi");
/** Names that code puts together, as `/flags/${country}.svg` or "/flags/" + country + ".svg". A hole is where anything can go. */
const TEMPLATE = /`([^`]*\$\{[^`]*)`/g, HOLES = /\$\{[^}]*\}/g, HOLE = "\0";
const SUM = new RegExp(`\\+\\s*["']([^"'\\n]*${ENDING})`, "gi"), BEFORE = /["']([^"'\n]*)["']\s*\+[^"'`;,\n]*$/;
/** Tells whether code names a file in full, or could when it puts a name together. */
function namedIn(code: string) {
  const names = new Set([...code.matchAll(WORD)].flatMap(([word]) => (/^(?:https?:)?\/\//.test(word) ? [] : [basename(word)])));
  const mixed = new Set([
    ...[...code.matchAll(TEMPLATE)].flatMap(([, it]) => it.replace(HOLES, HOLE).split(/[\s,]+/)),
    ...[...code.matchAll(SUM)].map(({ index, 1: end }) => HOLE + (BEFORE.exec(code.slice(Math.max(0, index - 200), index))?.[1] ?? "") + HOLE + end),
  ].map((it) => it.split(/[?#]/)[0]).filter((it) => it.includes(HOLE) && LAST.test(it)));
  const likes = [...mixed].map((it) => ({
    folder: /[^/\0]\//.test(it), top: /(?:^|\0)\/\0/.test(it),
    like: new RegExp(it.split(HOLE).map((fixed) => fixed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$"),
  }));
  const known = new Map<string, boolean>();
  /** A name that doesn't say its folder is only a guess, so the folder has to be in the code too. */
  const inCode = (folder: string) => known.get(folder) ?? known.set(folder, code.includes(folder)).get(folder)!;
  return {
    full(address: string) {
      const name = basename(address);
      return [name, encodeURI(name)].some((it) => names.has(it) || (/[\s()]/.test(it) && code.includes(it)));
    },
    partly(address: string) {
      const folder = address.slice(1, address.lastIndexOf("/") + 1);
      return likes.some((it) => it.like.test(address) && (it.folder || (folder ? inCode(folder) : it.top)));
    },
  };
}

/** A gray box of the same size, for a picture there is no room for. */
function box(bytes: Buffer) {
  try {
    const { width, height, orientation = 1 } = imageSize(bytes);
    const [w, h] = orientation > 4 ? [height, width] : [width, height];
    return "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><path fill="#888" fill-opacity=".25" d="M0 0h${w}v${h}H0z"/></svg>`);
  } catch {}
}

const RULE = /url\(\s*(['"]?)(\/[^)'"]+)\1\s*\)/g;
const addressIn = (url: string) => {
  try {
    return decodeURI(url.split(/[?#]/)[0]);
  } catch {
    return url;
  }
};

type Page = { runtime: string; styles: string; main: string; /** Code the page is sent when it asks for it. */ later: string[] };
/** The styles with their files written into them, and the files the code names, by address. */
export function served(dir: string, { runtime, styles, main, later }: Page, saved: boolean) {
  const sizes = new Map<string, number>();
  // A link could lead to anything on this machine, so neither the folder nor what is in it may be one.
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) for (const it of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(it.parentPath, it.name), address = "/" + relative(dir, path).split(sep).join("/");
    if (it.isFile() && typeOf(path) && !address.includes("/.")) sizes.set(address, statSync(path).size);
  }
  const all = [...sizes.keys()];
  if (!all.length) return { styles, files: {}, boxes: false, from: [] };

  let room = roomIn(runtime + styles + main, saved), boxes = false;
  const uses = new Map<string, number>();
  for (const [, , url] of styles.matchAll(RULE)) uses.set(addressIn(url), (uses.get(addressIn(url)) ?? 0) + 1);
  const inStyles = new Map<string, string | undefined>(), inCode = new Map<string, string | undefined>();
  /** Small ones first, so that most of them fit. */
  const send = (to: typeof inCode, some: string[]) => {
    for (const address of some.filter((it) => !to.has(it)).sort((a, b) => sizes.get(a)! - sizes.get(b)!)) {
      const weight = sizes.get(address)! * (to === inStyles ? uses.get(address)! : 1), image = typeOf(address).startsWith("image/");
      const fits = weight <= room, bytes = fits || image ? readFileSync(join(dir, address)) : undefined;
      if (fits) room -= weight;
      else boxes ||= image;
      to.set(address, bytes && (fits ? `data:${typeOf(address)};base64,${bytes.toString("base64")}` : box(bytes)));
    }
  };
  send(inStyles, all.filter((it) => uses.has(it)));
  const shown = all.filter((it) => !typeOf(it).startsWith("font/"));
  for (const code of [main, ...later]) {
    const { full, partly } = namedIn(code);
    send(inCode, shown.filter(full));
    send(inCode, shown.filter((it) => !full(it) && partly(it)));
  }
  return {
    styles: styles.replace(RULE, (rule, _, url) => { const data = inStyles.get(addressIn(url)); return data ? `url("${data}")` : rule; })
      // The page gives an image its file, and keeps the address beside it. See page/arrivals.ts.
      .replace(/\[src([*^$|~]?=(?:"[^"]*"|'[^']*'|[^\]"']+))\]/g, ":is([src$1],[data-studio-src$1])"),
    files: Object.fromEntries([...inCode].flatMap(([address, data]) => (data ? [[address, data]] : []))),
    boxes, from: [...new Set([...inStyles.keys(), ...inCode.keys()])].map((address) => join(dir, address)),
  };
}
