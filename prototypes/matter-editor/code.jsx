import { serverHost } from "../../lib/editor/local";
import { mount } from "./studio";

const app = document.getElementById("app");
const key = new URLSearchParams(location.search).get("key") ?? "";
async function open() {
  try {
    await mount(app, serverHost(key));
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
