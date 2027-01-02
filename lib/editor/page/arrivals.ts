// What an app adds to its page while it runs never went through the build. Here it gets its window, and the files it
// asks its own site for, as it arrives.
import { windowed } from "./window";

/** What can hold one of those, besides a style. */
const SHOWS = /^(?:img|source|video|image|use)$/;
const LOOKED_AT = "style,[style],img,source,video,image,use";
/** Where an image keeps the address it had, for the styles that look for it. */
const ADDRESS = "data-studio-src";

function bytesOf(data: string) {
  const at = data.indexOf(","), text = atob(data.slice(at + 1)), bytes = new Uint8Array(text.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** Stands in for a picture there was no room for. See source/served.ts. */
const isBox = (file: string) => file.startsWith("data:image/svg+xml,");

/** `files` has what the app keeps in its public folder, by path. */
export function arrivals(files: Record<string, string>, location: Location) {
  /** An app can live in a folder of its site, or ask from deeper in it. */
  function pathOf(address: string) {
    if (!address || /^(?:data|blob):/i.test(address)) return;
    try {
      const { origin, pathname } = new URL(address, location.href);
      if (origin === location.origin) for (let path = decodeURI(pathname); path; path = path.slice(1).replace(/^[^/]*/, "")) if (files[path]) return path;
    } catch {}
  }
  /** Short ones. An app can move a picture with its style on every frame, and the whole file would be in that style. */
  const names = new Map<string, string>();
  function sent(address: string) {
    const path = pathOf(address), file = path && files[path];
    if (!file) return;
    let name = names.get(path);
    if (!name) names.set(path, name = isBox(file) ? file : URL.createObjectURL(new Blob([bytesOf(file)], { type: file.slice(5, file.indexOf(";")) })));
    return name + (/#.*/.exec(address)?.[0] ?? "");
  }
  const styled = (css: string) => /vh|url\(/.test(css)
    ? windowed(css).replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g, (rule, _, address) => { const file = sent(address); return file ? `url("${file}")` : rule; }) : css;

  const sheets = new Map<string, string>();
  /** A browser only takes an icon from the page itself or from a file on the page's own site, so a sheet of icons moves into the page. */
  function icon(address: string) {
    const at = address.lastIndexOf("#"), path = pathOf(address), sheet = path ? files[path] : address.slice(0, at);
    if (at < 0 || !/^data:image\/svg\+xml[;,]/.test(sheet)) return;
    let own = sheets.get(sheet);
    if (!own) {
      sheets.set(sheet, own = `studio-icons-${sheets.size}-`);
      const holder = document.createElement("div");
      holder.setAttribute("aria-hidden", "true");
      holder.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
      const text = sheet.includes(";base64,") ? new TextDecoder().decode(bytesOf(sheet)) : decodeURIComponent(sheet.slice(sheet.indexOf(",") + 1));
      // Its names must not meet the ones the app's page has.
      holder.innerHTML = text.replace(/(\sid\s*=\s*["']|href\s*=\s*["']#|url\(\s*["']?#)/g, "$1" + own);
      document.documentElement.append(holder);
    }
    return "#" + own + address.slice(at + 1);
  }

  /** The best of these that is here. */
  function sizes(set: string) {
    const all = [...set.matchAll(/([^\s,]\S*[^\s,])(\s+[^\s,]+)?\s*(?:,|$)/g)].map(([, address, size = ""]) => ({ file: sent(address), address, size }));
    if (!all.some((it) => it.file)) return;
    const real = all.filter((it) => !isBox(it.file ?? it.address));
    return (real.length ? real : all).map((it) => (it.file ?? it.address) + it.size).join(", ");
  }

  const answers: Record<string, (value: string, element: Element) => string | undefined> = {
    style: styled, src: sent, poster: sent, srcset: sizes, href: (it, { localName }) => (localName === "use" ? icon : sent)(it),
  };
  const attributes = Object.keys(answers);
  function settle(element: Element, changed = attributes) {
    const { localName } = element, shows = SHOWS.test(localName);
    if (localName === "style") for (const it of element.childNodes) {
      const now = it instanceof Text ? styled(it.data) : undefined;
      if (now !== undefined && now !== it.nodeValue) it.nodeValue = now;
    }
    const old = shows && element.getAttribute("xlink:href");
    if (old) {
      element.removeAttribute("xlink:href");
      element.setAttribute("href", old);
    }
    for (const name of changed) {
      const value = (shows || name === "style") && element.getAttribute(name), now = value && answers[name](value, element);
      if (!now || now === value) continue;
      if (name === "src") element.setAttribute(ADDRESS, value);
      element.setAttribute(name, now);
    }
  }

  const { insertRule } = CSSStyleSheet.prototype;
  CSSStyleSheet.prototype.insertRule = function (rule, at) { return insertRule.call(this, styled(rule), at); };
  // A picture can also be loaded without ever being in the page, to draw with or to wait for.
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
  Object.defineProperty(HTMLImageElement.prototype, "src", { ...src, set(this: HTMLImageElement, address: string) {
    const file = sent(String(address));
    if (file) this.setAttribute(ADDRESS, address);
    src.set!.call(this, file ?? address);
  } });
  // By then the page holds all it was sent with, and the app hasn't started.
  document.addEventListener("readystatechange", () => {
    for (const element of document.querySelectorAll("[style]")) settle(element);
    new MutationObserver((records) => {
      for (const { attributeName, target, addedNodes } of records) {
        if (target instanceof Element && (attributeName || target.localName === "style")) settle(target, attributeName ? [attributeName] : []);
        for (const node of addedNodes) if (node instanceof Element) for (const it of [node, ...node.querySelectorAll(LOOKED_AT)]) settle(it);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: attributes });
  }, { once: true });
  /** A style with the addresses the app wrote. The ones its files have here are different in every copy of the page. */
  return (css: string) => css.includes("blob:") ? [...names].reduce((text, [path, name]) => text.replaceAll(name, path), css) : css;
}
