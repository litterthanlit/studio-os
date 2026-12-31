/**
 * A stand-in for a chat app, built from the published MCP Apps rules. The view
 * runs in an opaque sandbox with no network and only sees host messages. It is
 * not Claude or ChatGPT, and passing here does not prove either one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;
export type ChatPage = ReturnType<typeof chatPage>;

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'";

export function chatPage({ html, call, theme = "light", panel = false, suggestions = [], onSay }: {
  html: string; call(name: string, args: Json): Promise<Json>; theme?: "light" | "dark"; panel?: boolean;
  suggestions?: string[]; onSay?(text: string): void;
}) {
  document.documentElement.dataset.theme = theme;
  document.body.innerHTML = `<section class="chat"><header>Simulated chat</header><div class="log" role="log"></div>
    <form><div class="chips"></div><input aria-label="Message" placeholder="${onSay ? "Pick a message above" : "Reply"}"/></form></section>`;
  const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
  const log = $<HTMLDivElement>(".log");
  const frame = document.createElement("iframe");
  frame.title = "Studio";
  frame.setAttribute("sandbox", "allow-scripts");
  const slot = document.createElement("div");
  slot.className = "slot";
  let mode: "inline" | "fullscreen" = panel ? "fullscreen" : "inline";
  let result: Json | undefined;
  let height = 320;
  const state = { context: "", contexts: 0, messages: [] as string[], refused: [] as string[], loads: 0, calls: [] as string[] };
  const post = (body: Json) => frame.contentWindow?.postMessage({ jsonrpc: "2.0", ...body }, "*");
  const narrow = () => innerWidth < 820;
  const context = () => {
    const box = frame.getBoundingClientRect();
    return {
      theme, displayMode: mode, availableDisplayModes: ["inline", "fullscreen"],
      containerDimensions: mode === "inline" ? { width: box.width, maxHeight: 600 } : { width: box.width, height: box.height },
      // On a phone the composer stays on top of a full screen view.
      safeAreaInsets: { top: 0, right: 0, bottom: mode === "fullscreen" && narrow() ? 96 : 0, left: 0 },
    };
  };
  // The frame is moved with styles and never re-parented, because that would reload it.
  function place() {
    document.body.dataset.mode = result ? mode : "none";
    slot.style.height = mode === "inline" ? height + "px" : "0";
    if (!result) return;
    if (mode === "fullscreen") frame.removeAttribute("style");
    else {
      const box = slot.getBoundingClientRect(), clip = log.getBoundingClientRect();
      frame.style.cssText = `left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${height}px;clip-path:inset(${Math.max(0, clip.top - box.top)}px 0 ${Math.max(0, box.bottom - clip.bottom)}px round 12px)`;
    }
  }
  const changed = () => { place(); post({ method: "ui/notifications/host-context-changed", params: context() }); };
  addEventListener("resize", changed);
  log.addEventListener("scroll", place);
  addEventListener("message", async ({ data, source }) => {
    if (source !== frame.contentWindow || data?.jsonrpc !== "2.0") return;
    const { method, params, id } = data;
    if (method === "ui/initialize") {
      return post({ id, result: {
        protocolVersion: params.protocolVersion, hostInfo: { name: "simulated-chat", version: "1" },
        hostCapabilities: { serverTools: {}, updateModelContext: { text: {} }, message: { text: {} } }, hostContext: context(),
      } });
    }
    if (method === "ui/notifications/initialized") return post({ method: "ui/notifications/tool-result", params: result });
    if (method === "ui/notifications/size-changed") { if (mode === "inline" && params.height) { height = Math.min(600, params.height); place(); log.scrollTop = log.scrollHeight; } return; }
    if (method === "ui/request-display-mode") { mode = params.mode; post({ id, result: { mode } }); return changed(); }
    if (method === "tools/call") {
      state.calls.push(params.name);
      if (!params.name.startsWith("app_")) { state.refused.push(params.name); return post({ id, error: { code: -32601, message: "Not available to the view" } }); }
      try {
        const answer = await call(params.name, params.arguments);
        // Claude puts a longer reply in a file, and the view never sees it.
        if (JSON.stringify(answer).length > 150_000) throw new Error("The reply is too long for the view.");
        return post({ id, result: answer });
      }
      catch (error) { return post({ id, error: { code: -32000, message: String(error) } }); }
    }
    if (method === "ui/update-model-context") { state.context = params.content?.[0]?.text ?? ""; state.contexts++; }
    if (method === "ui/message") { state.messages.push(params.content?.[0]?.text ?? ""); }
    if (id !== undefined) post({ id, result: {} });
  });
  frame.addEventListener("load", () => { state.loads++; });

  const say = (who: "you" | "agent" | "tool", text: string) => {
    const line = document.createElement("p");
    line.className = who;
    line.textContent = text;
    log.append(line);
    log.scrollTop = log.scrollHeight;
    place();
  };
  for (const text of suggestions) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = text;
    chip.onclick = () => onSay?.(text);
    $(".chips").append(chip);
  }
  $<HTMLFormElement>("form").onsubmit = (event) => {
    event.preventDefault();
    const input = $<HTMLInputElement>("form input");
    if (input.value.trim()) onSay?.(input.value.trim());
    input.value = "";
  };
  return {
    state, say,
    mode: () => mode,
    setMode(next: typeof mode) { mode = next; changed(); },
    setTheme(next: typeof theme) { theme = next; document.documentElement.dataset.theme = next; changed(); },
    async open(args: Json) {
      result = await call("open_design_editor", args);
      log.append(slot);
      if (!frame.isConnected) {
        frame.srcdoc = html.replace("<head>", () => `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`);
        document.body.append(frame);
      } else post({ method: "ui/notifications/tool-result", params: result });
      place();
      return result;
    },
  };
}

export const chatStyle = `
*{box-sizing:border-box}html{color-scheme:light}html[data-theme=dark]{color-scheme:dark}
body{margin:0;height:100dvh;display:flex;overflow:hidden;font:15px/24px system-ui,sans-serif;background:light-dark(#fbfaf7,#1f1f1e);color:light-dark(#1d1d1b,#ecebe6)}
.chat{flex:1;min-width:0;display:flex;flex-direction:column;height:100%}
.chat header{padding:14px 24px;font-size:13px;line-height:20px;color:light-dark(#6b6a65,#a3a29c)}
.log{flex:1;overflow:auto;padding:16px 24px 24px;display:flex;flex-direction:column;gap:16px;width:100%;max-width:768px;margin:0 auto}
.log p{margin:0;max-width:60ch;white-space:pre-wrap}.log .you{align-self:flex-end;padding:10px 16px;border-radius:16px;background:light-dark(#efede6,#33322f)}
.log .tool{font-size:13px;line-height:20px;color:light-dark(#6b6a65,#a3a29c)}
.slot{flex:none;width:100%}
form{width:100%;max-width:768px;margin:0 auto;padding:0 24px 24px;display:grid;gap:12px}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chips button{min-height:44px;padding:0 16px;border:1px solid light-dark(#dcdad2,#45443f);border-radius:22px;background:none;color:inherit;font:inherit;font-size:14px;cursor:pointer}
form input{height:52px;padding:0 16px;border:1px solid light-dark(#dcdad2,#45443f);border-radius:16px;background:light-dark(#fff,#2a2a28);color:inherit;font:inherit}
iframe{position:fixed;border:0;z-index:1;border-radius:12px;background:transparent}
body[data-mode=fullscreen] iframe{top:0;right:0;bottom:0;left:auto;width:62vw;height:100%;border-radius:0;border-left:1px solid light-dark(#e4e2da,#3a3936)}
body[data-mode=fullscreen] .chat{padding-right:0;margin-right:62vw}
@media(max-width:819px){body[data-mode=fullscreen] iframe{width:100vw;border:0}body[data-mode=fullscreen] .chat{margin-right:0}body[data-mode=fullscreen] form{position:fixed;z-index:2;bottom:0;padding:12px 16px;background:light-dark(#fbfaf7,#1f1f1e)}body[data-mode=fullscreen] .chips{display:none}}
`;
