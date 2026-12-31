// WebRTC ignores every content policy, so it has to be taken away from the
// app's window before the app runs. A frame inside the page is a fresh window
// that still has it, and no policy can stop a page from making one. So only
// scripts written here may start, and each begins by taking WebRTC away from
// whichever window it finds itself in.
const GONE = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "WebTransport"];
const without = (scope: string) => GONE.map(name => `if(${scope}.${name})${scope}.${name}=void 0;`).join("");

// A function declaration takes effect before the first line, so the app could
// replace any name these lines use. `this` is not a name. Modules don't have
// it, but anything they declare as `window` fails the check and ends the
// script. As a classic script the same text can't redeclare `window` at all.
const CLASSIC = without("this") + "\n";
const MODULE = "if(window.window!==window)throw 0;" + without("window") + "\n";

const javascript = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:jscript|livescript|javascript1\.[0-5]))?$/i;
const SVG = "http://www.w3.org/2000/svg";
// "use strict" counts only among the strings a script opens with.
const gap = String.raw`(?:\s|//.*\n|/\*(?:[^*]|\*(?!/))*\*/)*`;
const strict = new RegExp(String.raw`^${gap}(?:(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')${gap}(?:;${gap})?)*?(["'])use strict\1`);

/** The same page, able to run `first`, then its own scripts, and nothing else.
 * Scripts and handlers that the app writes into the page later don't run. */
export async function lockPage(html: string, first: string): Promise<string> {
  // The browser's own parser, in a document that runs and loads nothing.
  // Anything it reads differently the second time has no digest and can't run.
  const page = new DOMParser().parseFromString(html, "text/html");
  const allowed: Promise<string>[] = [];
  function allow(script: Element, text: string) {
    script.textContent = text;
    allowed.push(digest(text));
  }

  for (const script of page.querySelectorAll("script")) {
    const type = script.getAttribute("type")?.trim() ?? "";
    const code = script.textContent;
    if (type.toLowerCase() === "module") allow(script, MODULE + code);
    else if (javascript.test(type)) allow(script, (strict.test(code) ? '"use strict";' : "") + CLASSIC + code);
  }

  // onload="" and the like can't have a digest without letting a frame inside
  // the page use it too. A script beside the element puts the same code in
  // place, in time for its load event, and leaves the page as it was.
  for (const element of page.querySelectorAll("*")) {
    const root = element === page.documentElement;
    const inside = element === page.body || element.namespaceURI === SVG;
    const owner = root ? "document.documentElement" : "document.currentScript." + (inside ? "parentNode" : "previousElementSibling");
    for (const { name, value } of [...element.attributes]) {
      if (!/^on[a-z]+$/.test(name)) continue;
      element.removeAttribute(name);
      const code = value.replace(/<(?=\/script|!--)/gi, "<\\");
      const script = page.createElementNS(inside ? element.namespaceURI : page.body.namespaceURI, "script");
      const given = element === page.body && name === "onerror" ? "event,source,lineno,colno,error" : "event";
      // A picture can finish loading before this runs. Setting its address again repeats the event.
      const late = element.localName === "img" && /^on(?:load|error)$/.test(name) ? `{const e=${owner};if(e.complete&&e.src)e.src=e.src}` : "";
      allow(script, `${CLASSIC}${owner}.${name}=function(${given}){with(document)with(this){${code}\n}};${late}document.currentScript.remove()`);
      if (root) page.head.append(script);
      else if (inside) element.prepend(script);
      else element.after(script);
    }
  }

  // The policy refuses these, but a browser may connect to the address first,
  // which tells its owner the name. A script can still do that. See README.md
  // in scripts/cloud/runner.
  for (const element of page.querySelectorAll("link")) element.removeAttribute("href");
  for (const element of page.querySelectorAll("meta[http-equiv=refresh i]")) element.removeAttribute("http-equiv");
  for (const element of page.querySelectorAll("iframe,frame")) element.removeAttribute("src");

  const guard = page.createElement("script");
  allow(guard, CLASSIC + first);
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "script-src " + (await Promise.all(allowed)).join(" ");
  page.head.prepend(policy, guard);
  return "<!DOCTYPE html>" + page.documentElement.outerHTML;
}

async function digest(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return `'sha256-${btoa(String.fromCharCode(...bytes))}'`;
}
