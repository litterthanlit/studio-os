"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { policy } from "./extract.mjs";
import type { LayoutLive } from "./validate";

type Value = { id: string; value: number };
export type LayoutRegion = { id: string; x: number; y: number; width: number; height: number };
type Props = { layout: LayoutLive; values: Value[]; onReady?: (ready: boolean) => void;
  regions?: RefObject<LayoutRegion[]> };

// Only this fixed controller and Studio's constant allowlist go into srcdoc.
// Untrusted data arrives once over the private port and is never parsed as HTML.
// No repo JavaScript, form fields, links, pointing events, or URL loads.
const controller = String.raw`
document.currentScript.remove();
addEventListener("message", function boot(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener("message", boot);
  const port = event.ports[0];
  const unsafe = new RegExp(policy.unsafe, "i");
  const state = new RegExp(policy.state);
  let targets;
  const fail = () => { port.postMessage(false); port.close(); };

  // A stylesheet declaration can match exactly and still lose the cascade.
  // Probe only this inert, hidden copy. Never touch the running application.
  function check(style, binding, elements) {
    const { name, min, max, step, value } = binding;
    const sign = max - value >= value - min ? 1 : -1;
    const room = sign > 0 ? max - value : value - min;
    const ticks = Math.min(Math.floor(room / step + 1e-6), Math.ceil(1 / step));
    if (ticks < 1) throw Error();
    const trial = binding.prefix + Number((value + sign * ticks * step).toFixed(8)) + binding.suffix;
    const read = node => {
      const css = getComputedStyle(node);
      return css.display === "none" ? null : css.getPropertyValue(name);
    };
    const before = elements.map(read);
    const original = style.cssText;
    try {
      style.setProperty(name, trial, style.getPropertyPriority(name));
      if (!elements.some((node, i) => read(node) !== before[i])) throw Error();
    } finally {
      style.cssText = original;
    }
  }

  // Only measure the inert, approved bindings. The gesture stays in Studio.
  // Wait for input to settle so a drag never forces synchronous layout.
  let measured = false, measuring;
  function boxes() {
    port.postMessage({ regions: targets.flatMap(({ binding, nodes }) =>
      nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { id: binding.id, x, y, width, height };
      })) });
  }
  function update(values) {
    let changed = false;
    for (const { id, value } of values) {
      for (const { style, binding } of targets) {
        if (binding.id !== id) continue;
        if (!Number.isFinite(value) || value < binding.min || value > binding.max) throw Error();
        const text = binding.prefix + value + binding.suffix;
        if (style.getPropertyValue(binding.name).trim() !== text) {
          style.setProperty(binding.name, text, style.getPropertyPriority(binding.name));
          changed = true;
          if (style.getPropertyValue(binding.name).trim() !== text) throw Error();
        }
      }
    }
    if (changed && measured) {
      clearTimeout(measuring);
      measuring = setTimeout(boxes, 80);
    }
  }

  port.onmessage = ({ data: { layout, values, measure } }) => {
    try {
      if (targets) return update(values);
      const sheets = layout.styles.map(text => {
        if (unsafe.test(text)) throw Error();
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(text);
        return sheet;
      });
      const base = new CSSStyleSheet();
      base.replaceSync("html { overflow: hidden !important; scroll-behavior: auto !important; overflow-anchor: none !important; }" +
        "*,*::before,*::after { pointer-events:none !important; animation:none !important; transition:none !important; }");
      document.adoptedStyleSheets = [...sheets, base];
      document.body.inert = true;
      const elements = [];
      const pixels = [];
      for (const [i, [parent, tag, attrs]] of layout.nodes.entries()) {
        if (tag === "#") {
          elements[parent].appendChild(document.createTextNode(attrs));
          elements.push(null);
          continue;
        }
        const svg = tag.startsWith("s:");
        if (svg ? !policy.svg.includes(tag.slice(2)) : !policy.html.includes(tag)) throw Error();
        const node = i === 0 ? document.documentElement : i === 1 ? document.body :
          svg ? document.createElementNS("http://www.w3.org/2000/svg", tag.slice(2)) : document.createElement(tag);
        for (const [key, value] of Object.entries(attrs)) {
          if (key === "src" && tag === "img" && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(value)) {
            node.src = value;
            pixels.push(node.decode());
          } else {
            if (!(policy.attrs.includes(key) || (svg && policy.svgAttrs.includes(key)) ||
                (state.test(key) && /^[\w.-]{0,60}$/.test(value))) || unsafe.test(value)) throw Error();
            node.setAttribute(key, value);
          }
        }
        if (i > 1) elements[parent].appendChild(node);
        elements.push(node);
      }
      targets = layout.bindings.map(binding => {
        const [i, ...path] = binding.index;
        const rule = path.reduce((group, index) => group.cssRules[index], sheets[i]);
        if (path.length && rule.selectorText !== binding.selector) throw Error();
        const style = (path.length ? rule : elements[i]).style;
        const expected = binding.prefix + binding.value + binding.suffix;
        if (style.getPropertyValue(binding.name).trim() !== expected) throw Error();
        const nodes = path.length ? [...document.querySelectorAll(binding.selector)].slice(0, 32) : [elements[i]];
        check(style, binding, nodes);
        return { style, binding, nodes };
      });
      update(values);
      Promise.all(pixels).then(() => requestAnimationFrame(() => {
        scrollTo({ top: layout.scrollY, behavior: "instant" });
        if (Math.round(scrollY) !== layout.scrollY) return fail();
        if (measure) { measured = true; boxes(); }
        port.postMessage(true);
      }), fail);
    } catch { fail(); }
  };
});
`;

function shell() {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(20))));
  const csp = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'",
    "object-src 'none'", "frame-src 'none'", "worker-src 'none'", "font-src 'none'",
    "img-src data:", "style-src 'unsafe-inline'", "script-src-attr 'none'", "script-src 'nonce-" + nonce + "'",
  ].join("; ");
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="referrer" content="no-referrer"><body><script nonce="${nonce}">const policy=${JSON.stringify(policy)};${controller}</script>`;
}

export function LiveLayout({ layout, values, onReady, regions }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const state = useRef({ onReady, values });
  const send = useRef<MessagePort | null>(null);
  useLayoutEffect(() => {
    const host = box.current!;
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.title = "Live layout";
    frame.tabIndex = -1;
    frame.inert = true;
    Object.assign(frame.style, {
      position: "absolute", inset: "0", display: "block", border: "none", pointerEvents: "none",
      width: layout.width + "px", height: layout.height + "px", transformOrigin: "0 0", opacity: "0",
    });
    const resize = () => {
      frame.style.transform = "scale(" + host.clientWidth / layout.width + ")";
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    const { port1, port2 } = new MessageChannel();
    const timeout = setTimeout(fail, 7000);
    function stop() {
      if (regions) regions.current = [];
      clearTimeout(timeout);
      observer.disconnect();
      port1.close();
      port2.close();
      send.current = null;
      frame.remove();
    }
    function fail() {
      stop();
      state.current.onReady?.(false);
    }
    port1.onmessage = ({ data }) => {
      if (regions && Array.isArray(data?.regions)) {
        regions.current = data.regions.slice(0, 1024).filter((box: LayoutRegion) => box && layout.ids.includes(box.id) &&
          [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0 && box.height > 0);
        return;
      }
      if (data !== true) return fail();
      clearTimeout(timeout);
      frame.style.opacity = "1";
      state.current.onReady?.(true);
    };
    // Opaque origin requires '*'. Transfer an empty boot message only to
    // this frame, then pass all data via the one-use channel.
    frame.addEventListener("load", () => {
      if (!frame.isConnected || !frame.contentWindow) return;
      frame.contentWindow.postMessage(null, "*", [port2]);
      send.current = port1;
      port1.postMessage({ layout, values: state.current.values, measure: !!regions });
    }, { once: true });
    frame.srcdoc = shell();
    host.appendChild(frame);
    resize();
    return stop;
  }, [layout, regions]);
  useLayoutEffect(() => {
    state.current = { onReady, values };
    send.current?.postMessage({ values });
  }, [values, onReady]);
  return <div ref={box} aria-hidden inert data-testid="cloud-live-layout"
    style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }} />;
}
