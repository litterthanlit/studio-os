"use client";

import { reportEditor, reportPage } from "./CanvasBridge";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { LayoutGrid, MessageSquarePlus } from "lucide-react";
import { useFeedback } from "@/components/modals/send-feedback";
import { chatHost, type SyncReply } from "@/lib/editor/chat";
import { chatCodeHost, type ChatCodeHost } from "@/lib/editor/chat-code";
import { activeOf, knowing, type EditorDoc, type Facts } from "@/lib/editor/document";
import type { EditorLoad } from "@/lib/editor/host";
import { ownerDraft, type DraftWarning } from "@/lib/editor/cloud/draft";
import { hostedDocument } from "@/lib/editor/cloud/known";
import { editedPages, PARTS_SEEN, savedRoute } from "@/lib/editor/cloud/pages";
import type { ReopenConflict, Runs } from "@/lib/editor/cloud/session";
import type { PageLink } from "@/lib/editor/page/protocol";
import { CodeEditor } from "@/prototypes/matter-editor/CodeEditor";
import { endWait, grow, Opening, startWait, Top, useAppName } from "./Opening";
import { Opener, type Choice, type Listed } from "./Opener";
import { Picker } from "./Picker";
import { besides, OtherPages, useAppPages, useCode, type Pictures } from "./Pages";
import { ownerReason, OwnerRequestError } from "./request";
import { liveRoute } from "@/lib/cloud/canvas";
import { noteOpened } from "@/lib/project-store";
import { linkedPages } from "@/lib/repo/page-pictures";
import { BackupNotice, ProjectNav, Status, useLeaving, type Notice } from "./Shell";
import type { Given } from "./Values";
import { hasStopped, noteStopped, pathFrom, visitIn, visitTo, wantedIn, type Visit, type Wanted } from "./visit";
import { AskAgain } from "./WhatRuns";
import styles from "./workshop.module.css";

export { Status };
export type Post = (input: { action: string; [key: string]: unknown }, signal?: AbortSignal) => Promise<object>;
type DesignInfo = { designId: string; conflict?: ReopenConflict; /** Its page was just built. */ fresh?: boolean };
type Session = { onOpened?(): void; notice?: Notice; checking?: boolean };
/** How long an open page goes before coming back to it asks GitHub about newer code again. */
const LOOK_AGAIN = 300_000;
/** A page that hasn't said it drew is shown anyway after this, so the person can see how far it got. */
const SHOW_ANYWAY = 8_000;
/** What says where a change shows is not worth a longer wait on the way out. */
const TOLD = 2_000;
const loadParts = () => import("@/prototypes/matter-editor/parts");
const loadInspector = async () => (await import("@/prototypes/matter-editor/FullInspector")).FullInspector;

/** The app's other pages, to stand beside this one. None at all is `null`, and not knowing yet is `undefined`.
 *  A design of the whole `app` draws the others too. */
type Beside = (here?: string, leaving?: ReturnType<typeof useLeaving>, app?: boolean) => ReactNode;

function Design({ ownerId, query, visit, designId, title, image, post, conflict, initial, fresh = false, onOpened, notice, checking, beside, onDrawn, named, onLinks }: DesignInfo & Session & {
  ownerId: string; query: string; visit: Visit; post: Post; initial: RefObject<object | undefined>; beside: Beside;
  onDrawn(app: boolean): void;
  named?: string[]; onLinks(links: PageLink[]): void;
  /** What stands in for the page until it draws. */
  title?: string; image?: string;
}) {
  const { projectId } = visit;
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<{ host: ChatCodeHost; opened: EditorLoad<EditorDoc> & { conflict?: ReopenConflict; reviewHint?: string } }>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [problem, report] = useState("");
  const [warning, warn] = useState<DraftWarning>();
  const [saveConflict, setSaveConflict] = useState(false);
  useEffect(() => view?.host.onStatus(status => setSaveConflict(status === "conflict")), [view]);
  const route = new URLSearchParams(query).get("route") ?? undefined;
  const source = view?.opened.doc.source;
  /** The address it is at, when it draws the whole app. */
  const at = source?.app && route;
  const [drew, reveal] = useState<string>(), [sound, trust] = useState<string>();
  const drawn = drew === (at ?? "");
  // A part of a page isn't a screen of the app, and neither is one that only said what is wrong.
  const screen = source && sound === (at ?? "") ? route ?? savedRoute({ ...source.entry, route: source.route }) : undefined;
  const commit = source?.commit ?? null, others = source?.app ? named : undefined;
  useEffect(() => {
    if (!screen || !liveRoute("screen", screen)) return;
    noteOpened(projectId, screen);
    reportPage({ projectId, designId, route: screen, commit, others: others?.filter(it => it !== screen) ?? [] });
  }, [projectId, designId, screen, commit, others]);
  /** The commit on screen, once GitHub has newer code for this page. */
  const [behind, outdate] = useState<string>();
  const newest = useRef(fresh);
  /** A saved page can come from a Studio that couldn't show it yet. That is worth one new build, with every edit kept. */
  const mend = () => {
    // One page of an app says nothing about the rest of it.
    if (at && at !== "/") return false;
    const worth = !newest.current && !hasStopped(designId);
    newest.current = true;
    if (!worth) noteStopped(designId);
    return worth;
  };
  const [asking, ask] = useState<{ runs: Runs; answer(yes: boolean): void }>();
  const [recovery, showRecovery] = useState<{ answer(restore: boolean): void }>();
  const app = useAppName(projectId);
  const feedback = useFeedback("editor");
  const seen = useRef<{ at: string; parts: string[] }>(undefined), telling = useRef<Promise<unknown>>(undefined);
  /** The canvas shows each change on the pages that have it. Only a design of the whole app has more than one. */
  function tellSeen(at: string, parts: string[]) {
    const was = seen.current, known = was?.at === at ? was.parts : [], more = parts.filter(it => !known.includes(it)).slice(0, PARTS_SEEN);
    if (!more.length) return;
    seen.current = { at, parts: [...known, ...more] };
    const told = post({ action: "seen", projectId, designId, at, parts: more }).catch(() => { seen.current = was; });
    telling.current = Promise.race([told, new Promise(done => setTimeout(done, TOLD))]);
  }
  const leaving = useLeaving(view?.host, telling);
  const question = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (recovery) question.current?.focus(); }, [recovery]);
  const arrived = useEffectEvent(() => onDrawn(!!source?.app));
  useEffect(() => {
    if (!view) return;
    if (drawn) {
      endWait();
      return arrived();
    }
    const timer = setTimeout(() => reveal(at ?? ""), SHOW_ANYWAY);
    return () => clearTimeout(timer);
  }, [view, drawn, at]);
  useEffect(() => {
    let closed = false;
    let openedByOwner = onOpened;
    const controller = new AbortController();
    const chooseRecovery = () => new Promise<boolean>(resolve => {
      // The authorized page has arrived. Keep it private if another tab
      // signs out or changes accounts while the question is open.
      openedByOwner?.();
      openedByOwner = undefined;
      const answer = (restore: boolean) => {
        controller.signal.removeEventListener("abort", stop);
        showRecovery(undefined);
        resolve(restore);
      };
      const stop = () => answer(false);
      controller.signal.addEventListener("abort", stop);
      showRecovery({ answer });
    });
    const agree = (runs: Runs) => new Promise<boolean>(resolve => {
      const answer = (yes: boolean) => {
        controller.signal.removeEventListener("abort", stop);
        ask(undefined);
        resolve(yes);
      };
      const stop = () => answer(false);
      controller.signal.addEventListener("abort", stop);
      ask({ runs, answer });
    });
    const call = async (action: string, args: object) => {
      try {
        const send = (runs?: string) => post({ ...args, ...(runs && { runs }), projectId, designId, action }, controller.signal)
          .catch(error => {
            if (controller.signal.aborted || error instanceof OwnerRequestError) throw error;
            throw new OwnerRequestError(0, ownerReason(error, action));
          });
        let reply = await send();
        // The commands can change again while the question is open.
        while (!closed && action === "page" && "consent" in reply) {
          const runs = reply.consent as Runs;
          if (!await agree(runs)) throw new Error("Studio didn’t open the newer code. Your design and edits are unchanged.");
          reply = await send(runs.key);
        }
        if (!closed && action === "sync") report("");
        if (action === "page" && "conflict" in reply) {
          const issue = reply.conflict as ReopenConflict;
          throw Object.assign(new Error(issue.message), { conflict: issue });
        }
        return reply;
      } catch (e) {
        if (!closed && action === "sync") report(ownerReason(e, action));
        throw e;
      }
    };
    const draft = ownerDraft(ownerId, projectId, designId, issue => { if (!closed) warn(issue); });
    const design = hostedDocument(designId, "Component");
    const host: ChatCodeHost = chatCodeHost(chatHost<EditorDoc>({
      document: design,
      draft,
      dark: () => (document.querySelector<HTMLElement>("[data-canvas-theme]")?.dataset.canvasTheme ?? document.documentElement.dataset.theme) === "dark",
      link: {
        sync: args => call("sync", args) as Promise<SyncReply>,
        ask: async () => false,
        tell() {},
      },
    }), async (tool, args) => {
      const first = tool === "app_load_design" && !host.current() && !Object.keys(args).length;
      let reply = first && initial.current ? initial.current : await call(tool === "app_load_design" ? "page" : "keep", args);
      if (!closed && first && "doc" in reply && "revision" in reply && typeof reply.revision === "number") {
        const { revision } = reply;
        let doc = reply.doc as EditorDoc;
        // An edit that never reached Studio can be on code this page starts without.
        const unknown = draft.parts().filter(id => !Object.hasOwn(doc.parts, id)).slice(0, 400);
        if (unknown.length) {
          doc = knowing(doc, (await call("page", { about: unknown }) as { facts: Facts }).facts);
          reply = { ...reply, doc };
        }
        await draft.confirmRecovery(doc, revision, chooseRecovery);
        controller.signal.throwIfAborted();
      }
      return reply;
    }, { reviewOnly: true, around: call }, design.learn);

    let looked = fresh ? Date.now() : 0;
    // It only ever adds an offer to what is on screen, so a failure stays quiet.
    const look = async () => {
      const commit = host.current()?.source.commit;
      if (!commit || document.hidden || Date.now() - looked < LOOK_AGAIN) return;
      looked = Date.now();
      const { newer } = await post({ action: "newer", projectId, designId }, controller.signal).catch(() => ({})) as { newer?: boolean };
      if (!closed && newer) outdate(commit);
    };
    document.addEventListener("visibilitychange", () => void look(), { signal: controller.signal });

    // Removing an iframe with browser Back does not fire beforeunload.
    // Check both exits synchronously, including any edit still under the pointer.
    const check = (event: Event) => {
      host.flushDraft();
      if (draft.atRisk()) event.preventDefault();
    };
    window.addEventListener("beforeunload", check, { signal: controller.signal });
    document.addEventListener("studio:check-close", check, { signal: controller.signal });

    void draft.reserve(controller.signal).then(() => closed ? undefined : host.load()).then(opened => {
      if (closed || !opened) return;
      initial.current = undefined;
      openedByOwner?.();
      // The edits survive a reload. Review needs a fresh check of the
      // source, so the button goes back to Keep until that check succeeds.
      const restored = !conflict && !host.hasUnsavedEdits() && Object.keys(activeOf(opened.doc).edits).length > 0;
      const reviewHint = restored ? "Your saved edits are here. Use Keep to review the code." : undefined;
      setView({ host, opened: { ...opened, reviewHint, conflict } });
      void look();
    }).catch(err => {
      host.close();
      controller.abort();
      if (!closed) {
        initial.current = undefined;
        endWait();
        setError(ownerReason(err, "page"));
      }
    });
    return () => { closed = true; controller.abort(); host.close(); };
  }, [ownerId, projectId, designId, post, conflict, initial, fresh, onOpened, attempt]);

  if (error) return <Status alert visit={visit}>
    <h1>Couldn’t open this design</h1>
    <p>{error}</p>
    <button onClick={() => { setError(""); retry(n => n + 1); }}>Retry opening</button>
    <a href={pathFrom(visit)}>Choose a component</a>
  </Status>;
  if (recovery) return <Status>
    <h1 ref={question} tabIndex={-1}>Restore edits from this tab?</h1>
    <p>Studio found unsaved edits. If you copied another tab, you may have undone them there.</p>
    <p>Use the saved version to review the unsaved values without applying them.</p>
    <button onClick={() => recovery.answer(false)}>Use saved version</button>{" "}
    <button onClick={() => recovery.answer(true)}>Restore edits</button>
  </Status>;
  const pages = beside(route ?? source?.route, leaving, source?.app);
  const cover = <Opening key={route} query={query} title={route ? undefined : title} image={image} done={drawn} pages={pages} />;
  if (!view) return cover;
  return <div className={styles.editor}>
    {/* Owner supplies a separate sign-in screen while the editor is private. Nobody can use it while it is covered. */}
    <div className={styles.frame} data-component-editor="" hidden={notice === "account"} inert={!drawn}>
      {/* A rejected sign-in can hide the private backup values. It cannot
          make a reload safe if the live editor still holds the only copy. */}
      <div id="app" ref={setRoot}>
        {root && <CodeEditor {...view} root={root} loadInspector={loadInspector} loadParts={loadParts} mend={mend} behind={behind} onLinks={source?.app ? onLinks : undefined} onSeen={source?.app ? tellSeen : undefined}
          onDrawn={fine => { reveal(at ?? ""); if (fine) trust(at ?? ""); }}
          app={app} at={at}
          // Until the cover goes, its own column is the one on screen. Here they only have their room.
          // A page names the others before it says it drew, so one that hasn't by then never will.
          pages={drawn ? pages ?? undefined : pages === null ? undefined : <></>}
          nav={notice === "account" ? undefined : alone => <ProjectNav visit={visit} alone={alone} leaving={leaving} host={view.host} notice={notice} problem={problem}
            conflict={saveConflict} checking={checking} noBackup={warning?.unavailable}
            warning={!checking && !notice ? warning : undefined} />}
          more={<>
            <a className="b" href={pathFrom(visit)} onClick={leaving.leave}><LayoutGrid size={17} strokeWidth={1.8} aria-hidden />All pages and parts</a>
            <button type="button" className="b" aria-haspopup="dialog" onClick={feedback.show}><MessageSquarePlus size={17} strokeWidth={1.8} aria-hidden />Send feedback</button>
          </>} />}
      </div>
    </div>
    {!checking && !notice && !problem && !saveConflict && warning && <div role="alert" className={styles.warning}>
      <BackupNotice warning={warning} />
    </div>}
    {asking && !checking && notice !== "account" && <AskAgain key={asking.runs.key} {...asking} />}
    {feedback.dialog}
    {cover}
  </div>;
}

const none: Pictures = new Map();

/** The values in an agent's link. */
function suggested(text: string | null): Given {
  try {
    const it: unknown = JSON.parse(text ?? "{}");
    return it && typeof it === "object" && !Array.isArray(it) ? it as Given : {};
  } catch { return {}; }
}

type Place = { is: "design"; design: DesignInfo; title?: string } |
  { is: "opening"; wanted: Wanted; chosen?: Choice; given: Given } | { is: "list"; listed?: Listed; from?: string };

export function Workshop({ ownerId, query, post, ...session }: { ownerId: string; query: string; post: Post } & Session) {
  /** The link that leads to what is on screen. It starts as the one that they came with. */
  const [link, go] = useState(query);
  const params = new URLSearchParams(link), visit = visitIn(params);
  const [place, show] = useState<Place>(() => {
    const designId = params.get("designId"), wanted = wantedIn(params);
    return designId ? { is: "design", design: { designId } } : wanted ? { is: "opening", wanted, given: suggested(params.get("props")) } : { is: "list" };
  });
  const [words, search] = useState(() => params.get("words") ?? params.get("file")?.slice(0, 200) ?? "");
  const initial = useRef<object | undefined>(undefined);
  const route = params.get("route") ?? undefined;
  const saving = useRef<Promise<void>>(undefined);
  const pages = useAppPages(visit.projectId, post, place.is === "list" ? "" : route ?? params.get("designId") ?? undefined, place.is !== "list", saving);
  /** The pages of an app that draws them all. Nobody knows them before it runs, and each page can have links to more. */
  const [named, name] = useState<string[]>();
  const [reads, read] = useState(false);
  const code = useCode(visit.projectId, post, reads && !!pages && besides(pages, named, route).length > 0);

  /** One entry in the history stands for all of it, as on the canvas. Reload and the way back go by what is on screen. */
  function follow(path: string) {
    window.history.replaceState(null, "", path);
    reportEditor();
    go(path.slice(path.indexOf("?") + 1));
  }
  const turn = (route: string, image?: string, picture?: HTMLElement, app?: boolean) => grow(() => {
    startWait(image);
    if (app && place.is === "design") return follow(pathFrom(visitTo(visit, route), { route, designId: place.design.designId }));
    follow(pathFrom(visitTo(visit, route), { route }));
    show({ is: "opening", wanted: { route }, given: {} });
  }, picture);
  const beside: Beside = (here, leaving, app) => {
    if (!pages) return;
    const routes = besides(pages, named, here), designId = params.get("designId"), mine = pages.recent.find(it => it.designId === designId);
    if (!routes.length) return app && !named ? undefined : null;
    return <OtherPages {...{ visit, routes }} code={app ? undefined : code} onLeave={leaving?.leave}
        pages={{ ...pages, recent: pages.recent.filter(it => it !== mine) }} edited={mine && editedPages(mine)}
        onOpen={(route, image, event, own) => {
          const picture = image ? event.currentTarget.firstElementChild as HTMLElement : undefined;
          byKey.current = !event.detail;
          // The whole app keeps its edits from page to page. Any other page is work of its own, so this one is saved first.
          const stays = app && !own, open = () => turn(route, image, picture, stays);
          if (leaving && !stays) return void leaving.save(open);
          saving.current = leaving?.settled().catch(() => {});
          open();
        }} />;
  };

  // The link they pressed is gone from the list, and the page it opened has its name in the first row.
  const byKey = useRef(false);
  function arrive(app: boolean) {
    read(!app);
    if (byKey.current && document.activeElement === document.body) document.querySelector<HTMLElement>("#app .brand")?.focus();
    byKey.current = false;
  }

  const image = route && pages?.pictures.get(route);
  if (place.is === "design") return <Design key={place.design.designId} image={image} {...place} {...place.design} {...session} {...{ ownerId, query: link, visit, post, initial, beside, named }} onDrawn={arrive}
    onLinks={links => name(known => linkedPages(links, known))} />;
  if (place.is === "opening") {
    const { wanted, chosen, given } = place;
    const route = "route" in wanted ? wanted.route : chosen?.it.route;
    return <Opener key={JSON.stringify(wanted)} {...{ query: link, visit, post, wanted, chosen, given }} fresh={params.has("fresh")}
      image={route && pages?.pictures.get(route)} pages={beside(route)}
      onList={listed => show({ is: "list", listed, from: chosen?.it.id ?? "" })}
      onOpened={({ initial: page, ...design }, title) => {
        // The link that opened it gives way, so reload always returns to the saved design.
        follow(pathFrom(visitTo(visit, route === params.get("route") ? undefined : route), { ...(route && { route }), designId: design.designId }));
        initial.current = page;
        // Without its page, this is the design they saved earlier.
        show({ is: "design", design: { ...design, fresh: !!page }, title });
      }} />;
  }
  return <main className={styles.stage}>
    <Top visit={visit} />
    <div className={styles.picker}>
      <Picker {...{ visit, params, post, words, search }} pictures={pages?.pictures ?? none} listed={place.listed} from={place.from}
        onOpen={(wanted, chosen) => show({ is: "opening", wanted, chosen, given: chosen && chosen.it.file === params.get("file") ? suggested(params.get("props")) : {} })} />
    </div>
  </main>;
}
