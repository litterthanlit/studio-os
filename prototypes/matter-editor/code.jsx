import { serverHost } from "../../lib/editor/local";
import { mount } from "./studio";

const app = document.getElementById("app");
const key = new URLSearchParams(location.search).get("key") ?? "";
mount(app, serverHost(key)).catch((error) => {
  app.innerHTML = '<p role="alert" class="code-stopped"></p>';
  app.firstChild.textContent = error.message;
});
