import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { chatHost, type ChatHost, type ChatStatus, type SyncReply } from "../../../lib/editor/chat";
import { fill, matter, strip, type MatterDoc } from "../../../lib/editor/matter";
import geist from "../../../prototypes/matter-editor/geist.woff2";
import { Mini, mount } from "../../../prototypes/matter-editor/studio";

/**
 * The editor inside a chat. Small, it is one live picture of the design and one
 * button. Beside the chat or full screen, it is the whole editor. Both show the
 * same document, so nothing is reloaded or lost when it changes size.
 */
type Context = NonNullable<ReturnType<App["getHostContext"]>>;
type Opened = { projectId: string; designId: string; revision: number; title: string };
type View = { context: Context; host?: ChatHost<MatterDoc>; opened?: Opened; status: ChatStatus; error?: string };

const app = new App(
  { name: "studio-editor", version: "1.0.0" },
  { availableDisplayModes: ["inline", "fullscreen"] },
  { autoResize: false },
);
let view: View = { context: {}, status: "saved" };
const listeners = new Set<() => void>();
function set(next: Partial<View>) {
  view = { ...view, ...next };
  for (const listen of listeners) listen();
}
const useView = () => useSyncExternalStore((listen) => { listeners.add(listen); return () => listeners.delete(listen); }, () => view);

app.ontoolresult = (result) => {
  if (result.isError) {
    const text = result.content?.find((item) => item.type === "text");
    set({ error: text?.type === "text" ? readable(text.text) : "Studio couldn’t open this design." });
    return;
  }
  const opened = result.structuredContent as Opened | undefined;
  if (!opened?.designId || !opened.projectId) return;
  if (view.opened?.designId === opened.designId) return;
  view.host?.close();
  const target = { projectId: opened.projectId, designId: opened.designId };
  const doc = result._meta?.["studio-os/design"] as MatterDoc | undefined;
  const host = chatHost<MatterDoc>({
    ...(doc ? { start: { doc, revision: opened.revision } } : {}),
    document: { designId: opened.designId, title: opened.title, strip, fill, changes: matter.changes, property: matter.property },
    dark: () => view.context.theme === "dark",
    link: {
      async sync(args) {
        const reply = await app.callServerTool({ name: "app_sync_design", arguments: { ...target, ...args } });
        const data = reply.structuredContent as SyncReply | undefined;
        if (reply.isError || typeof data?.revision !== "number") throw new Error("Not saved");
        return data;
      },
      tell(text) {
        if (app.getHostCapabilities()?.updateModelContext) void app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
      },
      async ask(text) {
        const reply = await app.sendMessage({ role: "user", content: [{ type: "text", text }] }).catch(() => undefined);
        return Boolean(reply && !reply.isError);
      },
    },
  });
  host.onStatus((status) => set({ status }));
  set({ host, opened, error: undefined });
};
app.onhostcontextchanged = (context) => set({ context: { ...view.context, ...context } });

function readable(text: string) {
  try { return String((JSON.parse(text) as { error?: string }).error ?? text); } catch { return text; }
}

function Editor({ host }: { host: ChatHost<MatterDoc> }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!root) return;
    let gone = false;
    let unmount: (() => void) | undefined;
    // The editor gets a fresh element each time, so opening and closing quickly can't mix two of them.
    const place = root.appendChild(document.createElement("div"));
    place.className = "editor";
    mount(place, host).then((stop) => { if (gone) stop(); else unmount = stop; }, () => setFailed(true));
    return () => { gone = true; unmount?.(); place.remove(); };
  }, [root, host]);
  if (failed) return <Message text="Studio couldn’t load this design. Ask to open it again." />;
  return <div ref={setRoot} className="editor-root" />;
}

function Card({ host, title }: { host: ChatHost<MatterDoc>; title: string }) {
  const { context, status } = useView();
  const [doc, setDoc] = useState(host.current);
  const [width, setWidth] = useState(document.documentElement.clientWidth);
  const [box, setBox] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let gone = false;
    void host.load().then((loaded) => { if (!gone) setDoc(loaded.doc); }, () => set({ error: "Studio couldn’t load this design. Ask to open it again." }));
    const stop = host.onRemote((update) => {
      const next = update.onto(host.current()!);
      setDoc(next);
      host.commit(next);
    });
    return () => { gone = true; stop(); };
  }, [host]);
  useEffect(() => {
    if (!box) return;
    const measure = () => {
      setWidth(box.clientWidth);
      void app.sendSizeChanged({ width: Math.ceil(box.offsetWidth), height: Math.ceil(box.offsetHeight) }).catch(() => {});
    };
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [box]);

  const board = doc?.boards[doc.index];
  const count = doc ? matter.changes(doc).length : 0;
  const canOpen = context.availableDisplayModes?.includes("fullscreen") ?? false;
  const open = async () => {
    host.wake();
    const reply = await app.requestDisplayMode({ mode: "fullscreen" }).catch(() => undefined);
    if (reply?.mode === "fullscreen") set({ context: { ...view.context, displayMode: "fullscreen" } });
  };
  return (
    <main ref={setBox} className={"chat-card" + (context.theme === "dark" ? " dark" : "")}>
      <div className="chat-card-stage" aria-hidden="true">
        {board ? <Mini b={board} dark={context.theme === "dark"} live={undefined} width={width < 560 ? 390 : 816} /> : <div className="chat-card-wait" />}
      </div>
      <footer>
        <div>
          <h1>{title}</h1>
          <p role="status">
            {status === "offline" ? "Not saved yet. Trying again." : count ? `${count} ${count === 1 ? "change" : "changes"}` : "Original"}
          </p>
        </div>
        {canOpen && <button type="button" onClick={() => void open()} disabled={!board}>Edit</button>}
      </footer>
    </main>
  );
}

const Message = ({ text }: { text: string }) => <main className="chat-message" role="alert"><p>{text}</p></main>;

function Studio() {
  const { context, host, opened, status, error } = useView();
  const large = context.displayMode === "fullscreen";
  const inset = context.safeAreaInsets;
  useEffect(() => {
    const page = document.documentElement;
    page.dataset.size = large ? "large" : "card";
    page.style.colorScheme = context.theme ?? "light";
  }, [large, context.theme]);
  useEffect(() => {
    // Inline messages and loading need a height too. The card reports its own.
    if (!large && (error || !host)) void app.sendSizeChanged({ height: error ? 96 : 320 }).catch(() => {});
  }, [large, error, host]);
  if (error) return <Message text={error} />;
  if (!host || !opened) return <main className="chat-card" aria-busy="true"><div className="chat-card-wait" /><span className="sr">Opening Studio</span></main>;
  if (!large) return <Card host={host} title={opened.title} />;
  return (
    <div className="chat-editor" style={inset && { padding: `${inset.top}px ${inset.right}px ${inset.bottom}px ${inset.left}px` }}>
      <Editor host={host} />
      {status === "offline" && <p className="chat-offline" role="status">Not saved yet. Trying again.</p>}
    </div>
  );
}

const face = new FontFace("Geist", geist, { weight: "100 900" });
document.fonts.add(face);
void face.load().catch(() => {});
createRoot(document.getElementById("app")!).render(<Studio />);
void app.connect().then(() => set({ context: { ...view.context, ...app.getHostContext() } }), () => set({ error: "This chat can’t show Studio here." }));
