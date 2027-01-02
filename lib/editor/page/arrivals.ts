// What an app adds to its page while it runs never went through the build, so it is put right as it arrives.
import { windowed } from "./window";

const STYLED = "style,[style]";

export function arrivals() {
  const settle = (element: Element) => {
    if (element.localName === "style") for (const it of element.childNodes) if (it instanceof Text && windowed(it.data) !== it.data) it.data = windowed(it.data);
    const style = element.getAttribute("style");
    if (style && windowed(style) !== style) element.setAttribute("style", windowed(style));
  };
  const { insertRule } = CSSStyleSheet.prototype;
  CSSStyleSheet.prototype.insertRule = function (rule, at) { return insertRule.call(this, windowed(rule), at); };
  // By then the page holds all it was sent with, and the app hasn't started.
  document.addEventListener("readystatechange", () => {
    for (const element of document.querySelectorAll("[style]")) settle(element);
    new MutationObserver((records) => {
      for (const { type, target, addedNodes } of records) {
        if (target instanceof Element && (type === "attributes" || target.localName === "style")) settle(target);
        for (const node of addedNodes) if (node instanceof Element) for (const it of [node, ...node.querySelectorAll(STYLED)]) settle(it);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
  }, { once: true });
}
