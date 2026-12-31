import { serverHost } from "../../lib/editor/local";
import { mount } from "./studio";

const app = document.getElementById("app");
const key = new URLSearchParams(location.search).get("key") ?? "";
async function open() {
  try {
    // A standalone server serves one component. Its draft is one whole
    // document in localStorage, so two writable tabs would replace each
    // other's work. The browser releases this lock even on a tab crash.
    if (!navigator.locks) return await mount(app, serverHost(key));
    await navigator.locks.request("studio-local-editor", { ifAvailable: true }, async lock => {
      if (!lock) throw new Error("This design is open in another tab. Close that tab, then retry opening here.");
      await mount(app, serverHost(key));
      await new Promise(resolve => addEventListener("pagehide", resolve, { once: true }));
    });
  } catch (error) {
    const message = document.createElement("p");
    message.className = "code-stopped";
    message.setAttribute("role", "alert");
    message.textContent = error.message;
    const retry = document.createElement("button");
    retry.textContent = "Retry opening";
    retry.onclick = () => {
      retry.disabled = true;
      void open();
    };
    message.append(" ", retry);
    app.replaceChildren(message);
  }
}
void open();
addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
