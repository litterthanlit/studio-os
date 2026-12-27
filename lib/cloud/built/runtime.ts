// Runs exclusively in a sandboxed srcdoc. Keep the loader independent
// of Studio's JS, DOM and storage. No repository bytes go in the loader URL.
const policy = [
  "default-src 'none'", "base-uri https://build.invalid", "form-action 'none'",
  "script-src 'unsafe-inline' blob: data:", "style-src 'unsafe-inline' blob: data:",
  "img-src blob: data:", "font-src blob: data:", "media-src blob: data:",
  "connect-src blob: data:", "worker-src 'none'", "frame-src 'none'",
].join("; ");

export const bootstrap = String.raw`<!doctype html>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<script>
const channel = new MessageChannel();
channel.port1.onmessage = ({ data: { files, theme } }) => {
  channel.port1.close();
  const base = "https://build.invalid/";
  const types = {
    js:"text/javascript", mjs:"text/javascript", css:"text/css", svg:"image/svg+xml",
    woff:"font/woff", woff2:"font/woff2", ttf:"font/ttf", otf:"font/otf",
    png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif", webp:"image/webp",
    avif:"image/avif", ico:"image/x-icon", mp3:"audio/mpeg", wav:"audio/wav",
    mp4:"video/mp4", webm:"video/webm", json:"application/json", wasm:"application/wasm"
  };
  const assets = new Map(), styles = new Map(), imports = Object.create(null);
  const text = bytes => new TextDecoder().decode(bytes);
  const url = (data, type) => URL.createObjectURL(new Blob([data], { type }));
  let html;
  for (const file of files) {
    const key = new URL(file.path, base).href;
    const bytes = file.code ?? Uint8Array.from(atob(file.data), c => c.charCodeAt(0));
    const ext = file.path.split(".").pop().toLowerCase();
    if (file.path === "index.html") html = text(bytes);
    else if (ext === "css") styles.set(key, text(bytes));
    else if (!["html","htm"].includes(ext)) {
      assets.set(key, url(bytes, types[ext] || "application/octet-stream"));
      if (ext === "js" || ext === "mjs") imports[key] = assets.get(key);
    }
  }

  function local(value, from = base) {
    if (!value || /^(#|blob:|data:)/i.test(value)) return value;
    try {
      const resolved = new URL(value, from);
      const key = resolved.origin + resolved.pathname;
      if (styles.has(key)) {
        const source = styles.get(key);
        styles.delete(key);
        assets.set(key, url(css(source, key), "text/css"));
      }
      if (assets.has(key)) return assets.get(key) + resolved.hash;
    } catch {}
    return value;
  }
  const media = value => value.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/ig,
    (_, mode) => mode.toLowerCase() === theme ? "(min-width: 0px)" : "(max-width: 0px)");
  function css(value, from) {
    return media(value)
      .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi,
        (_, quote, path) => "url(" + quote + local(path.trim(), from) + quote + ")")
      .replace(/@import\s+(["'])([^"']+)\1/gi,
        (_, quote, path) => "@import " + quote + local(path, from) + quote);
  }

  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("base,meta[http-equiv],link[rel=preconnect],link[rel=dns-prefetch]").forEach(el => el.remove());
  for (const el of doc.querySelectorAll("*")) {
    for (const attr of ["src","href","xlink:href","poster"]) {
      if (!el.hasAttribute(attr)) continue;
      const value = el.getAttribute(attr);
      const mapped = local(value);
      if (mapped !== value) el.setAttribute(attr, mapped);
    }
    if (el.hasAttribute("srcset") && !el.getAttribute("srcset").includes("data:"))
      el.setAttribute("srcset", el.getAttribute("srcset").split(",").map(item =>
        item.trim().replace(/^\S+/, path => local(path))).join(", "));
    if (el.hasAttribute("style")) el.setAttribute("style", css(el.getAttribute("style")));
    if (el.hasAttribute("media")) el.setAttribute("media", media(el.getAttribute("media")));
    if (el.localName === "style") el.textContent = css(el.textContent);
  }
  const map = doc.createElement("script");
  map.type = "importmap";
  map.textContent = JSON.stringify({ imports }).replace(/</g,"\\u003c");
  doc.head.prepend(map);
  const root = doc.createElement("base");
  root.href = base;
  doc.head.prepend(root);
  for (const el of [...document.querySelectorAll("meta")].reverse()) doc.head.prepend(el.cloneNode(true));
  doc.documentElement.style.colorScheme = theme;

  document.open();
  const match = window.matchMedia.bind(window);
  window.matchMedia = query => match(media(String(query)));
  // Frameworks often create images or lazy chunk links after the HTML parser
  // has finished. Map only local static resources. The CSP stays in force.
  const dynamic = {
    img: "src", source: "src", video: "src", audio: "src", link: "href", script: "src"
  };
  for (const [tag, property] of Object.entries(dynamic)) {
    const element = document.createElement(tag);
    const proto = Object.getPrototypeOf(element);
    const descriptor = Object.getOwnPropertyDescriptor(proto, property);
    if (!descriptor?.set || !descriptor.configurable) continue;
    Object.defineProperty(proto, property, {
      ...descriptor, set(value) { descriptor.set.call(this, local(String(value))); }
    });
  }
  const set = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function(name, value) {
    return set.call(this, name, dynamic[this.localName] === name ? local(String(value)) : value);
  };
  const read = window.fetch.bind(window);
  window.fetch = (input, init) => read(typeof input === "string" || input instanceof URL
    ? local(String(input)) : input, init);
  document.write("<!doctype html>" + doc.documentElement.outerHTML);
  document.close();
};
parent.postMessage("studio-build-ready", "*", [channel.port2]);
</script>`;
