/** Puts a happy-dom window behind the browser globals so a proof can mount real editor components. */
import { Window } from "happy-dom";

const GLOBALS = [
  "document", "localStorage", "sessionStorage", "Node", "Element", "HTMLElement", "HTMLInputElement",
  "HTMLTextAreaElement", "HTMLDialogElement", "SVGElement", "Event", "CustomEvent", "KeyboardEvent", "MouseEvent",
  "PointerEvent", "WheelEvent", "ResizeObserver", "IntersectionObserver", "MutationObserver", "getComputedStyle",
  "matchMedia", "requestAnimationFrame", "cancelAnimationFrame", "navigator", "CSS", "DOMRect", "location", "history",
] as const;

export function installHappyDom(url: string): Window {
  const window = new Window({ url });
  const define = (name: string, descriptor: PropertyDescriptor) =>
    Object.defineProperty(globalThis, name, { configurable: true, ...descriptor });
  define("window", { value: window, writable: true });
  define("self", { value: window, writable: true });
  define("IS_REACT_ACT_ENVIRONMENT", { value: true, writable: true });
  // Read through the window, so replacing `window.localStorage` also changes the bare global.
  for (const name of GLOBALS) define(name, { get: () => (window as unknown as Record<string, unknown>)[name] });
  return window;
}
