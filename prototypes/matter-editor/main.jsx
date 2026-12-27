import { localHost } from "../../lib/editor/host";
import { start } from "./model.mjs";
import { mount } from "./studio";

const saved = (x) => (x?.boards?.length ? x : start());
mount(document.getElementById("app"), localHost("studio-matter-full-v1", saved));
