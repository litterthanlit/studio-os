/**
 * A minimal in-memory DOM for mounting the real inspector with react-dom/client in a proof
 * (elements, text, inputs, selects, focus), plus helpers to find elements and call the React
 * props a browser event would reach. Importing this module installs `window`, `document`,
 * `HTMLElement` and `ResizeObserver` on globalThis, so import it before React.
 *
 * Used by scripts/inspector-rows-proof.ts, scripts/inspector-layout-proof.ts and
 * scripts/inspector-layers-proof.ts.
 */
import assert from "node:assert/strict";

// ─── Minimal DOM (enough for react-dom/client: elements, text, inputs, selects) ─

class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  ownerDocument: FakeDocument;
  nodeType: number;
  nodeName: string;
  constructor(nodeType: number, nodeName: string, doc: FakeDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = (doc ?? this) as FakeDocument;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  appendChild(child: FakeNode) {
    child.parentNode?.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    if (!before) return this.appendChild(child);
    child.parentNode?.removeChild(child);
    this.childNodes.splice(this.childNodes.indexOf(before), 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child: FakeNode) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  addEventListener() {}
  removeEventListener() {}
  remove() {
    this.parentNode?.removeChild(this);
  }
  contains(other: FakeNode | null): boolean {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value) this.appendChild(new FakeText(value, this.ownerDocument));
  }
}

class FakeText extends FakeNode {
  nodeValue: string;
  constructor(value: string, doc: FakeDocument) {
    super(3, "#text", doc);
    this.nodeValue = value;
  }
  get textContent() {
    return this.nodeValue;
  }
  set textContent(value: string) {
    this.nodeValue = value;
  }
}

class FakeElement extends FakeNode {
  attributes = new Map<string, string>();
  style: Record<string, string> & { setProperty: (k: string, v: string) => void } = Object.assign(
    Object.create(null) as Record<string, string>,
    { setProperty(this: Record<string, string>, key: string, value: string) { this[key] = value; } },
  );
  namespaceURI: string;
  tagName: string;
  private valueProp: string | undefined;
  selected = false;
  defaultSelected = false;
  constructor(tag: string, doc: FakeDocument, namespaceURI = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = namespaceURI;
  }
  get value(): string {
    if (this.tagName === "SELECT") return this.options.find((o) => o.selected)?.value ?? "";
    if (this.valueProp !== undefined) return this.valueProp;
    const attr = this.attributes.get("value");
    if (attr !== undefined) return attr;
    return this.tagName === "OPTION" ? this.textContent : "";
  }
  set value(next: string) {
    this.valueProp = String(next);
  }
  /** react-dom walks `select.options` to mark the selected one. */
  get options(): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement && c.tagName === "OPTION") out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
  }
  setAttributeNS(_ns: string, name: string, value: string) {
    this.setAttribute(name, value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string) {
    return this.attributes.has(name);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  get className() {
    return this.getAttribute("class") ?? "";
  }
  set className(value: string) {
    this.setAttribute("class", value);
  }
  /** Tag-name selectors only ("button"), enough for components that focus their first control. */
  querySelector(selector: string): FakeElement | null {
    const tag = selector.toUpperCase();
    const find = (n: FakeNode): FakeElement | null => {
      for (const c of n.childNodes) {
        if (c instanceof FakeElement) {
          if (c.tagName === tag) return c;
          const hit = find(c);
          if (hit) return hit;
        }
      }
      return null;
    };
    return find(this);
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  blur() {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  /** The fake DOM has no contenteditable; the keyboard scope reads this before its selector. */
  isContentEditable = false;
  /** Selector lists of tags, `[attr]`, `[attr="value"]` and `.class` parts, as the canvas keyboard scope uses. */
  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesCompound(this, part.trim()));
  }
  /** Popovers look for `.editor-shell` (none here, so they portal to body); the keyboard scope for the inspector root. */
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    for (let n = this.parentNode; n; n = n.parentNode) {
      if (n instanceof FakeElement && n.matches(selector)) return n;
    }
    return null;
  }
}

const COMPOUND = /^([a-z][a-z0-9]*)?((?:\[[^\]]+\]|\.[\w-]+)*)$/i;
const PART = /\[([\w-]+)(?:="([^"]*)")?\]|\.([\w-]+)/g;
function matchesCompound(el: FakeElement, compound: string): boolean {
  const m = COMPOUND.exec(compound);
  if (!m) throw new Error(`fake DOM: unsupported selector "${compound}"`);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  for (const [, attr, value, cls] of m[2].matchAll(PART)) {
    if (cls !== undefined) {
      if (!el.className.split(/\s+/).includes(cls)) return false;
    } else if (value === undefined ? !el.hasAttribute(attr) : el.getAttribute(attr) !== value) {
      return false;
    }
  }
  return true;
}

/**
 * Rendered sizes the fake DOM reports, per canvas item: what the inspector reads when switching
 * W/H to Fixed (rect / zoom) and what its ResizeObserver reports for the Hug/Fill placeholder.
 * Desktop and mobile artboards share node ids, so different sizes per item prove the lookup is
 * scoped to the inspected artboard. "title" is wider so a multi-select of box + title differs.
 */
const MEASURED = { width: 321, height: 123 };
const MEASURED_MOBILE = { width: 343, height: 80 };
function measuredFor(itemId: string, nodeId: string) {
  const base = itemId === "mob" ? MEASURED_MOBILE : MEASURED;
  return nodeId === "title" ? { ...base, width: 500 } : base;
}
type FakeRendered = { itemId: string; nodeId: string; getBoundingClientRect: () => { width: number; height: number } };
const SCOPED_NODE = /^\[data-canvas-item-id="([^"]+)"\] \[data-node-id="([^"]+)"\]$/;

/** ResizeObserver stub: reports the fake rendered size of each observed node once, on observe. */
class FakeResizeObserver {
  constructor(private callback: (entries: unknown[]) => void) {}
  observe(target: FakeRendered) {
    const size = measuredFor(target.itemId, target.nodeId);
    queueMicrotask(() => this.callback([{ target, borderBoxSize: [{ inlineSize: size.width, blockSize: size.height }] }]));
  }
  unobserve() {}
  disconnect() {}
}

class FakeDocument extends FakeNode {
  activeElement: FakeElement | null = null;
  defaultView: unknown = null;
  documentElement: FakeElement;
  head: FakeElement;
  body: FakeElement;
  constructor() {
    super(9, "#document", null);
    this.documentElement = new FakeElement("html", this);
    this.head = new FakeElement("head", this);
    this.body = new FakeElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  getElementById() {
    return null;
  }
  /** Only the artboard-scoped node lookup resolves; an unscoped `[data-node-id]` query finds nothing. */
  querySelector(selector: string): FakeRendered | null {
    const match = SCOPED_NODE.exec(selector);
    if (!match) return null;
    const [, itemId, nodeId] = match;
    return { itemId, nodeId, getBoundingClientRect: () => ({ ...measuredFor(itemId, nodeId) }) };
  }
  querySelectorAll() {
    return [];
  }
  createElement(tag: string) {
    return new FakeElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new FakeElement(tag, this, ns);
  }
  createTextNode(value: string) {
    return new FakeText(value, this);
  }
}

const document = new FakeDocument();
class HTMLIFrameElement {}
class HTMLElement {}
const fakeWindow = {
  document,
  HTMLIFrameElement,
  HTMLElement,
  event: undefined,
  addEventListener() {},
  removeEventListener() {},
  setTimeout,
  clearTimeout,
  requestAnimationFrame: (callback: (time: number) => void) => setTimeout(() => callback(Date.now()), 0),
  cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
};
document.defaultView = fakeWindow;
Object.assign(globalThis, {
  window: fakeWindow,
  document,
  HTMLElement,
  ResizeObserver: FakeResizeObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
});

// ─── DOM helpers ─────────────────────────────────────────────────────────────

function* walk(node: FakeNode): Generator<FakeElement> {
  for (const child of node.childNodes) {
    if (child instanceof FakeElement) {
      yield child;
      yield* walk(child);
    }
  }
}
const all = (root: FakeNode, pred: (el: FakeElement) => boolean) => [...walk(root)].filter(pred);
const first = (root: FakeNode, pred: (el: FakeElement) => boolean) => all(root, pred)[0] ?? null;
const byAttr = (name: string, value?: string) => (el: FakeElement) =>
  value === undefined ? el.hasAttribute(name) : el.getAttribute(name) === value;

function closest(el: FakeElement, pred: (el: FakeElement) => boolean): FakeElement | null {
  for (let n: FakeNode | null = el; n; n = n.parentNode) if (n instanceof FakeElement && pred(n)) return n;
  return null;
}

/** react-dom sets an input's type as a property, not an attribute. */
const inputType = (el: FakeElement) => (el as unknown as { type?: string }).type ?? el.getAttribute("type");

type Props = Record<string, unknown>;
function reactProps(el: FakeElement): Props {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  assert.ok(key, `<${el.tagName.toLowerCase()}> has React props`);
  return (el as unknown as Record<string, Props>)[key];
}
const noopEvent = { preventDefault() {}, stopPropagation() {} };

export {
  FakeNode,
  FakeElement,
  document,
  MEASURED,
  MEASURED_MOBILE,
  all,
  first,
  byAttr,
  closest,
  inputType,
  reactProps,
  noopEvent,
};
export type { Props };
