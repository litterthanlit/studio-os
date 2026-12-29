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
const strict = /^(?:\s|\/\/.*\n|\/\*[\s\S]*?\*\/)*(["'])use strict\1/;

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
  // the page use it too. A script at the end puts the same code in place.
  let count = 0;
  for (const element of page.querySelectorAll("*")) {
    for (const { name, value } of [...element.attributes]) {
      if (!/^on[a-z]+$/.test(name)) continue;
      element.removeAttribute(name);
      const id = String(count++);
      element.setAttribute("data-studio-" + name, id);
      const code = value.replace(/<(?=\/script|!--)/gi, "<\\");
      const script = page.createElement("script");
      allow(script, `${CLASSIC}document.querySelector('[data-studio-${name}="${id}"]').${name}=function(event,source,lineno,colno,error){with(document)with(this){${code}\n}}`);
      page.body.append(script);
    }
  }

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
