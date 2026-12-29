// Standalone. The disposable Chromium VM also receives this file, without the
// Studio dependency tree. Never pass the candidate source to the app's world.
const slots = /\{\{([A-Za-z0-9_-]+)\}\}/g;
const property = /(?:^|[\s{,;'"])(--[\w-]+|[a-zA-Z][\w-]*)["']?\s*:\s*(["']?)\s*(?:(hue-rotate|brightness|saturate|contrast|blur|rotate|repeat)\(\s*)?$/;
const inline = /^(?:\s*<)([a-z][a-z0-9]*)\b([^<>]*?)\sstyle\s*=\s*(\{\{|["'])([^<>]*)$/s;
const supported = /^(?:--[a-zA-Z][\w-]{0,70}|(?:(?:min-|max-)?(?:width|height)|(?:column-|row-)?gap|(?:padding|margin|inset|border-radius)(?:-(?:top|right|bottom|left|block|inline|start|end)){0,2}|font-size|font-weight|line-height|letter-spacing|word-spacing|opacity|border-width|outline-offset|top|left|right|bottom|flex-basis|filter|transform))$/;
const simple = /^(:root|[a-zA-Z][\w-]{0,60}|[.#][a-zA-Z_][\w-]{0,90})?(?:\[(data-[a-z][a-z0-9-]{0,47})(?:=(["']?)([\w.-]{0,60})\3)?\])?$/;

// Match only exact, short selector chains. CSSOM canonicalizes attribute
// values to double quotes even when the edited source uses unquoted names.
function selectorText(source) {
  const terms = source.split(/\s+/);
  if (terms.length > 4) return;
  const result = [];
  for (const term of terms) {
    const part = simple.exec(term);
    if (!part || !term) return;
    const [, base, key, , value] = part;
    const state = value === undefined ? key : key + '="' + value + '"';
    result.push((base ?? "") + (key ? "[" + state + "]" : ""));
  }
  return result.join(" ");
}

// A bound value must own a complete declaration. A label, a color substring,
// an arbitrary arithmetic expression or a number found on screen is not enough.
function slot(before, after, control) {
  const prop = property.exec(before);
  if (!prop || control.unit === "scale" || control.unit === "ms") return;
  const repeat = prop[3] === "repeat";
  const end = repeat
    ? /^\s*,\s*(1fr|minmax\(0(?:px)?,\s*1fr\))\s*(\))\s*(["']?)\s*([;},>]|$)/.exec(after)
    : /^(px|%|deg)?\s*(\)?)\s*(["']?)\s*(?:!important\s*)?([;},>]|$)/.exec(after);
  if (!end) return;
  const name = prop[1].startsWith("--") ? prop[1] : prop[1].replace(/[A-Z]/g, c => "-" + c.toLowerCase());
  if (repeat) {
    if (!/^grid-template-(columns|rows)$/.test(name) || control.min < 1 || control.max > 64 ||
        ![control.min, control.max, control.step].every(Number.isInteger)) return;
  } else {
    if (!supported.test(name) || !!prop[3] !== !!end[2]) return;
    if (prop[3] && name !== (prop[3] === "rotate" ? "transform" : "filter")) return;
  }
  const start = before.lastIndexOf("<");
  const tag = start >= 0 && inline.exec(before.slice(start));
  const jsx = tag && tag[3] === "{{";
  let suffix = repeat ? "" : end[1] ?? "";
  if (jsx && !prop[2] && !prop[3] && !name.startsWith("--") && control.unit === "px") suffix = "px";
  if (suffix !== (control.unit === "number" ? "" : control.unit)) return;
  const shared = {
    id: control.id, name, value: control.value,
    prefix: prop[3] ? prop[3] + "(" : "",
    suffix: repeat ? (end[1] === "1fr" ? ", 1fr)" : ", minmax(0px, 1fr))") : suffix + (prop[3] ? ")" : ""),
  };
  if (tag) {
    if (jsx ? prop[2] !== end[3] || /\}\}/.test(tag[4]) : tag[4].includes(tag[3])) return;
    if (!jsx && end[3] && end[3] !== tag[3]) return;
    const attrs = {};
    for (const match of tag[2].matchAll(/\s(id|class|className|aria-labelledby)\s*=\s*["']([^"'<>]{1,512})["']/g))
      attrs[match[1] === "className" ? "class" : match[1]] = match[2];
    return { ...shared, tag: tag[1], attrs };
  }
  const last = before.lastIndexOf("{");
  if (last < 0 || last < before.lastIndexOf("}") || prop[2] || end[3]) return;
  const selector = before.slice(Math.max(
    before.lastIndexOf("}", last - 1), before.lastIndexOf("{", last - 1),
    before.lastIndexOf(";", last - 1),
  ) + 1, last).replace(/^.*<style\b[^>]*>/is, "").trim();
  const normalized = selectorText(selector);
  if (normalized) return { ...shared, selector: normalized };
}

export function layoutSlots(option) {
  const found = [];
  const invalid = new Set();
  let count = 0;
  for (const edit of option.edits) {
    for (const match of edit.replace.matchAll(slots)) {
      if (++count > 32) return [];
      const [part, id] = match;
      const control = option.controls.find(c => c.id === id);
      if (!control) continue;
      const at = match.index;
      const before = edit.replace.slice(0, at).replace(slots, "0");
      const after = edit.replace.slice(at + part.length);
      const binding = slot(before, after, control);
      if (!binding) invalid.add(id);
      else found.push(binding);
    }
  }
  return found.filter(b => !invalid.has(b.id));
}

export const policy = {
  html: ("html body header footer main section nav aside article div span a button p h1 h2 h3 h4 h5 h6 " +
    "figure figcaption picture img strong em small ol ul li dl dt dd label abbr address b bdi bdo blockquote " +
    "br cite code data del dfn hr i ins kbd mark pre q rp rt ruby s samp sub sup time u var wbr " +
    "details summary menu table caption colgroup col tbody thead tfoot tr td th").split(" "),
  svg: "svg g path circle line polyline polygon rect ellipse text tspan".split(" "),
  attrs: ("id class style dir lang role hidden open width height colspan rowspan " +
    "aria-labelledby aria-hidden aria-expanded aria-current aria-selected aria-pressed").split(" "),
  state: "^data-[a-z][a-z0-9-]{0,47}$",
  selector: "\\[(data-[a-z][a-z0-9-]{0,47})(?:=\\\"([\\w.-]{0,60})\\\")?\\]",
  svgAttrs: ("viewBox preserveAspectRatio fill fill-opacity fill-rule stroke stroke-width stroke-linecap " +
    "stroke-linejoin stroke-opacity stroke-dasharray stroke-dashoffset opacity transform x y x1 y1 x2 y2 " +
    "d points cx cy r rx ry clip-rule vector-effect").split(" "),
  // Defense in depth. The frame additionally has a deny-all CSP, a fresh opaque
  // origin, no listeners for user input and no way to navigate to a document.
  unsafe: "(?:\\b(?:url|src|image-set|paint)\\s*\\(|@(?:import|font-face|namespace)|(?:https?|file|javascript|blob|data):|//|\\0)",
  max: 2_400_000,
  maxNodes: 16_000,
};

// Run in an isolated CDP world, not in the page's JS environment. Flattening
// keeps the packet depth constant even for deep framework trees.
function readMirror({ sites, policy }) {
  if (innerWidth !== 1280 || innerHeight !== 800 || !document.body) return null;
  const unsafe = new RegExp(policy.unsafe, "i");
  const selector = new RegExp(policy.selector, "g");
  const states = new Map();
  let size = 0;
  let rasters = 0;
  const nodes = [];
  const styles = [];
  const controls = sites.map(() => []);
  const { fits, match, clean, prune, walk } = {
    fits(s) {
      size += s.length;
      if (size > policy.max) throw Error();
      return s;
    },
    match(style, location) {
      for (const [index, site] of sites.entries()) {
        if (site.selector ? site.selector !== location.selector :
          site.tag !== location.tag || Object.entries(site.attrs).some(([k, v]) => location.attrs[k] !== v)) continue;
        const expected = site.prefix + site.value + site.suffix;
        if (style.getPropertyValue(site.name).trim() === expected) controls[index].push(location.index);
      }
    },
    clean(style) {
      // Declarations returned by CSSOM are already parsed. Drop all resources,
      // including references from custom properties. Never transfer font files.
      if (!unsafe.test(style.cssText)) return;
      for (const key of [...style]) {
        if (unsafe.test(style.getPropertyValue(key))) style.removeProperty(key);
      }
      if (unsafe.test(style.cssText)) style.cssText = "";
    },
    prune(group, path, active) {
      for (let k = 0; k < group.cssRules.length; k++) {
        const rule = group.cssRules[k];
        const type = rule.constructor.name;
        if (!["CSSStyleRule", "CSSNestedDeclarations", "CSSMediaRule", "CSSLayerBlockRule",
          "CSSSupportsRule", "CSSLayerStatementRule", "CSSContainerRule", "CSSPropertyRule"].includes(type) ||
          (rule.selectorText && unsafe.test(rule.selectorText)) ||
          (type === "CSSPropertyRule" && unsafe.test(rule.cssText))) {
          group.deleteRule(k--);
          continue;
        }
        let included = active;
        if (type === "CSSMediaRule") {
          const applies = matchMedia(rule.conditionText).matches;
          rule.media.mediaText = applies ? "all" : "not all";
          included = active && applies;
        }
        if (type === "CSSSupportsRule") included = active && CSS.supports(rule.conditionText);
        const index = [...path, k];
        if (rule.style) {
          clean(rule.style);
          if (included && rule.selectorText) {
            // Only preserve state that the app's stylesheet tests. Presence
            // selectors get an empty flag, never arbitrary data-* contents.
            for (const [, key, value] of rule.selectorText.matchAll(selector)) {
              if (!states.has(key)) states.set(key, new Set());
              states.get(key).add(value ?? "");
            }
            match(rule.style, { selector: rule.selectorText, index });
          }
        }
        if (rule.cssRules?.length) prune(rule, index, included);
      }
    },
    walk(node, parent, depth) {
      if (nodes.length >= policy.maxNodes || depth > 128) throw Error();
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data) nodes.push([parent, "#", fits(node.data)]);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      let tag = node.localName;
      if (["style", "script", "template", "noscript", "title", "head", "meta", "link", "base"].includes(tag)) return;
      const svg = node.namespaceURI === "http://www.w3.org/2000/svg";
      const computed = getComputedStyle(node);
      const attrs = {};
      let skip = false;
      if (node !== document.body && node !== document.documentElement &&
          (computed.display === "none" || node.hidden || (tag === "input" && node.type === "hidden"))) {
        nodes.push([parent, "span", { hidden: "" }]);
        return;
      }
      if (node.shadowRoot) {
        // A development server can leave an empty portal behind. Omit only
        // zero-sized portals whose shadow tree has no rendered descendants.
        const bounds = node.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node.shadowRoot);
        if (!bounds.width && !bounds.height &&
            ![...range.getClientRects()].some(r => r.width && r.height)) return;
        throw Error();
      }
      for (const attr of node.attributes) {
        const key = attr.name;
        const statesForKey = states.get(key);
        if (statesForKey) {
          if (statesForKey.has(attr.value)) attrs[key] = fits(attr.value);
          else if (statesForKey.has("")) attrs[key] = "";
          continue;
        }
        if (!(policy.attrs.includes(key) || (svg && policy.svgAttrs.includes(key)))) continue;
        if (key === "style" || unsafe.test(attr.value) || attr.value.length > 16_384) continue;
        attrs[key] = fits(attr.value);
      }
      const cleanStyle = document.createElement("span").style;
      cleanStyle.cssText = node.style?.cssText ?? "";
      clean(cleanStyle);
      if (svg) {
        if (!policy.svg.includes(tag)) return;
        tag = "s:" + tag;
      } else if (tag === "img" || tag === "canvas") {
        const w = Math.ceil(node.clientWidth), h = Math.ceil(node.clientHeight);
        if (w && h) {
          if (w > 1600 || h > 1600 || (rasters += w * h) > 2_000_000) throw Error();
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          if (tag === "canvas" || (node.complete && node.naturalWidth)) {
            canvas.getContext("2d").drawImage(node, 0, 0, w, h);
            attrs.src = fits(canvas.toDataURL("image/png"));
          }
          attrs.width = String(w);
          attrs.height = String(h);
        }
        tag = "img";
        skip = true;
      } else if (["input", "select", "textarea"].includes(tag) || node.isContentEditable) {
        // Preserve the box but never transfer the input, placeholder or selection.
        tag = "span";
        skip = true;
        for (const key of ["display", "width", "height", "border", "padding", "background-color", "border-radius"])
          cleanStyle.setProperty(key, computed.getPropertyValue(key));
      } else if (!policy.html.includes(tag)) {
        if (["iframe", "video", "object", "embed"].includes(tag)) throw Error();
        tag = "div";
      }
      if (cleanStyle.cssText) attrs.style = fits(cleanStyle.cssText);
      const index = nodes.length;
      match(cleanStyle, { tag, attrs, index: [index] });
      nodes.push([parent, tag, attrs]);
      if (computed.visibility !== "visible" || computed.opacity === "0") skip = true;
      if (node === document.documentElement) walk(document.body, index, depth + 1);
      else if (!skip) for (const child of node.childNodes) walk(child, index, depth + 1);
    },
  };
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    // A blocked external font link can still leave an unreadable StyleSheet
    // in the document. Do not fetch it or ask for cross-origin CSS rules.
    if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
    if (sheet.disabled || (sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches)) continue;
    if (styles.length >= 100 || sheet.cssRules.length > 15000) return null;
    const copy = new CSSStyleSheet();
    const text = [...sheet.cssRules].filter(r => !(r instanceof CSSImportRule)).map(r => r.cssText).join("\n");
    if (text.length > policy.max) return null;
    copy.replaceSync(text);
    prune(copy, [styles.length], true);
    const safeText = [...copy.cssRules].map(r => r.cssText).join("\n");
    if (unsafe.test(safeText)) return null;
    styles.push(fits(safeText));
  }
  walk(document.documentElement, -1, 0);
  const rejected = new Set();
  for (const [index, values] of controls.entries()) {
    if (values.length !== 1) rejected.add(sites[index].id);
  }
  const locations = controls.map(([location], i) => rejected.has(sites[i].id) ? null : location);
  if (locations.every(v => !v)) return null;
  const result = { width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY), nodes, styles, locations };
  return JSON.stringify(result).length <= policy.max ? result : null;
}

export async function layoutLive(page, option) {
  const sites = layoutSlots(option);
  if (!sites.length) return null;
  const cdp = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await cdp.send("Page.getFrameTree");
    const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id, worldName: "studio-layout",
    });
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      executionContextId, functionDeclaration: readMirror.toString(),
      arguments: [{ value: { sites, policy } }], returnByValue: true,
    });
    return exceptionDetails || !result.value || Buffer.byteLength(JSON.stringify(result.value)) > policy.max
      ? null : result.value;
  } finally {
    await cdp.detach();
  }
}
