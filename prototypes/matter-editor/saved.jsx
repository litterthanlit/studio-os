import { carry, parseDoc } from "../../lib/editor/document";
import { localHost } from "../../lib/editor/host";
import { changeFor } from "../../lib/editor/source/write";
import { mount } from "./studio";

// The component, its document and its source travel inside the page, so there is nothing to build a change with.
const { doc, html, files } = JSON.parse(
  document.getElementById("opened").textContent,
);
const { root, entry } = doc.source;
const drafts = localHost(
  "studio-editor-saved:" + [root, entry.file, entry.name].join(":"),
  parseDoc,
);
mount(document.getElementById("app"), {
  ...drafts,
  async load() {
    const saved = (await drafts.load()).doc;
    return { doc: saved ? carry(doc, saved).doc : doc, revision: 0, html };
  },
  keep: async (now, lost) => changeFor(now, files, lost),
});
