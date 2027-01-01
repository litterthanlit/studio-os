import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { useEffect, useState, useSyncExternalStore, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { chatHost, type ChatDocument, type ChatHost, type ChatStatus, type SyncReply } from "../../../lib/editor/chat";
import { chatCodeHost } from "../../../lib/editor/chat-code";
import { hostedDocument } from "../../../lib/editor/cloud/known";
import { component } from "../../../lib/editor/component";
import { activeOf, type Edits, type EditorDoc } from "../../../lib/editor/document";
import { tidied } from "../../../lib/editor/groups";
import type { DocumentKind } from "../../../lib/editor/kind";
import type { CodeHost } from "../../../lib/editor/local";
import { fill, matter, strip, type MatterDoc } from "../../../lib/editor/matter";
import { Rest, Version as version } from "../../../prototypes/matter-editor/CodeEditor";
import geist from "../../../prototypes/matter-editor/geist.woff2";
import { Mini, mount } from "../../../prototypes/matter-editor/studio";

/**
 * The editor inside a chat. Small, it is one live picture of the design and one
 * button. Beside the chat or full screen, it is the whole editor. Both show the
 * same document, so nothing is reloaded or lost when it changes size.
 */
type Context = NonNullable<ReturnType<App["getHostContext"]>>;
type Opened = { projectId: string; designId: string; revision: number; title: string; kind: Shown["kind"]; sessionUrl?: string };
type Consent = { needsConsent: true; sessionUrl: string };
type Shown = { kind: "matter"; doc: MatterDoc } | { kind: "component"; doc: EditorDoc; html?: string };
type Doc = Shown["doc"];
/** What a card and an editor need. A design's kind decides which document it is, and both sides of that agree. */
type Host = Omit<ChatHost<Doc>, "keep"> & Pick<CodeHost, "later">;
type View = { context: Context; host?: Host; opened?: Opened; status: ChatStatus; error?: string; consent?: string; handoff?: string };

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

// Some chat apps disable opening links from a panel. Offer the owner a copyable
// link instead and leave their edits mounted behind it.
async function openStudio(url: string) {
  if (app.getHostCapabilities()?.openLinks) {
    const reply = await app.openLink({ url }).catch(() => undefined);
    if (reply && !reply.isError) return;
  }
  set({ handoff: url });
}

app.ontoolresult = (result) => {
  if (result.isError) {
    const text = result.content?.find((item) => item.type === "text");
    set({ error: text?.type === "text" ? readable(text.text) : "Studio couldn’t open this design." });
    return;
  }
  const opened = result.structuredContent as Opened | Consent | undefined;
  if (opened && "needsConsent" in opened) {
    view.host?.close();
    set({ host: undefined, opened: undefined, consent: opened.sessionUrl, handoff: undefined, error: undefined });
    return;
  }
  if (!opened?.designId || !opened.projectId) return;
  if (view.host && view.opened?.designId === opened.designId) {
    // After a failure, asking for the same design again loads it again. The host stays, with any edit not saved yet.
    if (view.error) set({ error: undefined });
    return;
  }
  view.host?.close();
  const target = { projectId: opened.projectId, designId: opened.designId };
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await app.callServerTool({ name, arguments: { ...target, ...args } });
    const text = reply.content?.find((item) => item.type === "text");
    if (reply.isError || !reply.structuredContent) throw new Error(text?.type === "text" ? readable(text.text) : "Studio didn’t answer.");
    return reply.structuredContent;
  };
  const hosted = <D,>(kind: DocumentKind<D>, more: Pick<ChatDocument<D>, "strip" | "fill">) => {
    const doc = result._meta?.["studio-os/design"] as D | undefined;
    return chatHost<D>({
      ...(doc ? { start: { doc, revision: opened.revision } } : {}),
      document: { designId: opened.designId, title: opened.title, changes: kind.changes, property: kind.property, ...more },
      dark: () => view.context.theme === "dark",
      link: {
        sync: async (args) => await call("app_sync_design", args) as SyncReply,
        tell(text) {
          if (app.getHostCapabilities()?.updateModelContext) void app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
        },
        async ask(text) {
          const reply = await app.sendMessage({ role: "user", content: [{ type: "text", text }] }).catch(() => undefined);
          return Boolean(reply && !reply.isError);
        },
      },
    });
  };
  const url = opened.sessionUrl;
  const design = url ? hostedDocument(opened.designId, opened.title) : undefined;
  const host = (opened.kind === "component"
    ? chatCodeHost(hosted(component, design ?? { strip: (doc) => doc, fill: tidied }), call,
      url ? { openStudio: () => openStudio(url) } : { key: String(result._meta?.["studio-os/key"] ?? "") }, design?.learn)
    : hosted(matter, { strip, fill })) as unknown as Host;
  host.onStatus((status) => set({ status }));
  set({ host, opened, consent: undefined, handoff: undefined, error: undefined });
};
app.onhostcontextchanged = (context) => set({ context: { ...view.context, ...context } });

function readable(text: string) {
  try { return String((JSON.parse(text) as { error?: string }).error ?? text); } catch { return text; }
}

function Editor({ host }: { host: Host }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!root) return;
    let gone = false;
    let unmount: (() => void) | undefined;
    // The editor gets a fresh element each time, so opening and closing quickly can't mix two of them.
    const place = root.appendChild(document.createElement("div"));
    place.className = "editor";
    mount(place, host).then((stop) => { if (gone) stop(); else unmount = stop; }, () => {
      if (!gone) set({ error: "Studio couldn’t load this design. Ask to open it again." });
    });
    return () => { gone = true; unmount?.(); place.remove(); };
  }, [root, host]);
  return <div ref={setRoot} className="editor-root" />;
}

const Version = version as unknown as ComponentType<{ html: string; edits: Edits; width: number; title: string; theme?: "dark" }>;
/** The design itself, small. A real component is running here too. */
function Picture({ shown, dark, width }: { shown: Shown; dark: boolean; width: number }) {
  if (shown.kind === "matter") return <Mini b={shown.doc.boards[shown.doc.index]} dark={dark} live={undefined} width={width} />;
  return shown.html ? <Version html={shown.html} edits={activeOf(shown.doc).edits} width={width} title="" theme={dark ? "dark" : undefined} /> : null;
}

function Card({ host, title, kind, sessionUrl }: { host: Host; title: string; kind: Opened["kind"]; sessionUrl?: string }) {
  const { context, status } = useView();
  const [doc, setDoc] = useState(host.current);
  const [html, setHtml] = useState<string>();
  const [review, setReview] = useState(false);
  const [width, setWidth] = useState(document.documentElement.clientWidth);
  const [box, setBox] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let gone = false;
    void host.load().then((loaded) => { if (!gone) { setDoc(loaded.doc); setHtml(loaded.html); setReview(false); } }, (error) => {
      if (gone) return;
      if (error?.conflict) { setHtml(undefined); setReview(true); }
      else set({ error: "Studio couldn’t load this design. Ask to open it again." });
    });
    const stop = host.onRemote((update) => {
      const next = update.onto(host.current()!);
      setDoc(next);
      host.commit(next);
      if (host.stale?.()) void host.load("page").then((loaded) => { if (!gone) { setDoc(loaded.doc); setHtml(loaded.html); } }, () => {});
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

  const shown = doc && (kind === "matter" || html) ? { kind, doc, html } as Shown : undefined;
  const count = !shown ? 0 : (shown.kind === "matter" ? matter.changes(shown.doc) : component.changes(shown.doc)).length;
  const canOpen = context.availableDisplayModes?.includes("fullscreen") ?? false;
  const open = async () => {
    host.wake();
    const reply = await app.requestDisplayMode({ mode: "fullscreen" }).catch(() => undefined);
    if (reply?.mode === "fullscreen") set({ context: { ...view.context, displayMode: "fullscreen" } });
    else if (sessionUrl) await openStudio(sessionUrl);
  };
  return (
    <main ref={setBox} className={"chat-card" + (context.theme === "dark" ? " dark" : "")}>
      <div className="chat-card-stage" aria-hidden="true">
        <Rest.Provider value={host.later}>
          {shown ? <Picture shown={shown} dark={context.theme === "dark"} width={width < 560 ? 390 : 816} /> : <div className="chat-card-wait" />}
        </Rest.Provider>
      </div>
      <footer>
        <div>
          <h1>{title}</h1>
          <p role="status">
            {review ? "Review unmatched edits" : status === "conflict" ? host.saved() : status === "offline" ? "Not saved yet. Trying again." : count ? `${count} ${count === 1 ? "change" : "changes"}` : "Original"}
          </p>
        </div>
        {canOpen ? <button type="button" onClick={() => void open()} disabled={!shown && !review}>Edit</button> :
          sessionUrl && <button type="button" onClick={() => void openStudio(sessionUrl)}>Open in Studio</button>}
      </footer>
    </main>
  );
}

const Message = ({ text }: { text: string }) => <main className="chat-message" role="alert"><p>{text}</p></main>;

function CopyLink({ url }: { url: string }) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  useEffect(() => { dialog?.showModal(); }, [dialog]);
  return (
    <dialog ref={setDialog} className="studio-link" aria-label="Open in Studio" onClose={() => set({ handoff: undefined })}>
      <p>Open this link or copy it to your browser.</p>
      <a href={url} target="_blank" rel="noopener noreferrer">{url}</a>
      <button type="button" onClick={() => dialog?.close()}>Close</button>
    </dialog>
  );
}

function Studio() {
  const { context, host, opened, status, error, consent } = useView();
  const large = context.displayMode === "fullscreen";
  const inset = context.safeAreaInsets;
  useEffect(() => {
    const page = document.documentElement;
    page.dataset.size = large ? "large" : "card";
    page.style.colorScheme = context.theme ?? "light";
  }, [large, context.theme]);
  useEffect(() => {
    // Inline messages and loading need a height too. The card reports its own.
    if (!large && (error || !host)) void app.sendSizeChanged({ height: consent || (error && opened?.sessionUrl) ? 212 : error ? 96 : 320 }).catch(() => {});
  }, [large, error, host, consent, opened]);
  const link = consent ?? (error && opened?.sessionUrl);
  if (link) return (
    <main className={"chat-card studio-consent" + (context.theme === "dark" ? " dark" : "")}>
      <footer>
        <div>
          <h1>{error ? "Continue in Studio" : "Choose what to run"}</h1>
          <p>{error || "Confirm the component in Studio. Then ask your agent to reopen it here."}</p>
        </div>
        <button type="button" onClick={() => void openStudio(link)}>Open in Studio</button>
      </footer>
    </main>
  );
  if (error) return <Message text={error} />;
  if (!host || !opened) return <main className="chat-card" aria-busy="true"><div className="chat-card-wait" /><span className="sr">Opening Studio</span></main>;
  if (!large) return <Card host={host} title={opened.title} kind={opened.kind} sessionUrl={opened.sessionUrl} />;
  return (
    <div className="chat-editor" style={inset && { padding: `${inset.top}px ${inset.right}px ${inset.bottom}px ${inset.left}px` }}>
      <Editor host={host} />
      {status === "conflict" && <p className="chat-offline" role="alert">{host.saved()}</p>}
      {status === "offline" && <p className="chat-offline" role="status">Not saved yet. Trying again.</p>}
    </div>
  );
}

function Handoff() {
  const { handoff } = useView();
  return handoff ? <CopyLink url={handoff} /> : null;
}

const face = new FontFace("Geist", geist, { weight: "100 900" });
document.fonts.add(face);
void face.load().catch(() => {});
createRoot(document.getElementById("app")!).render(<><Studio /><Handoff /></>);
void app.connect().then(() => set({ context: { ...view.context, ...app.getHostContext() } }), () => set({ error: "This chat can’t show Studio here." }));
