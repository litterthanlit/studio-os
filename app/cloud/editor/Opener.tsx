import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { changedSelection } from "@/lib/editor/cloud/owner-errors";
import { pageTitle } from "@/lib/editor/cloud/pages";
import { cn } from "@/lib/utils";
import type { Candidate, Catalog, Opened } from "@/lib/editor/cloud/session";
import { Cover, endWait, grow, Opening, resumeWait, Top, useAppName } from "./Opening";
import { ownerReason } from "./request";
import { Status } from "./Shell";
import { readValues, Values, type Given } from "./Values";
import type { Visit, Wanted } from "./visit";
import { runsLine, WhatRuns } from "./WhatRuns";
import type { Post } from "./Workshop";
import card from "./card.module.css";
import styles from "./workshop.module.css";

/** Something from the app's list, with what the list says about running it. */
export type Choice = { catalog: Catalog; it: Candidate; /** Nobody pressed it. Nothing else fits the link. */ only?: boolean };
/** The list as it was just read, and the path they asked for when nothing in it can open that. */
export type Listed = { catalog: Catalog; route?: string; page?: Candidate };

export function title({ file, name, label, route }: Pick<Candidate, "file" | "name" | "label" | "route">) {
  return route ? pageTitle(route) : label ?? (name === "default" ? file.split("/").pop()!.replace(/\.[jt]sx$/, "") : name);
}

const focus = (el: HTMLElement | null) => el?.focus();
type Yes = { runs?: string; props: Given };
type Step = { is: "opening" } | { is: "asking" } | { is: "stuck"; why: string };

/** From one press to the page. It stops on the way only when the owner has something to agree to or to fill in. */
export function Opener({ query, visit, post, wanted, chosen, image, pages, onOpened, onList, ...link }: {
  query: string; visit: Visit; post: Post; wanted: Wanted; chosen?: Choice; image?: string; pages?: ReactNode;
  /** Values an agent put in the link. The owner sees them, and can change them, before anything runs. */
  given: Given; fresh?: boolean;
  onOpened(result: Extract<Opened, { designId: string }>, title: string): void;
  /** Without a list, it has to be read again. */
  onList(listed?: Listed): void;
}) {
  const { projectId } = visit;
  const suggested = Object.keys(link.given).length > 0;
  // A part on its own can take values the page would have given it. A page brings its own.
  const asks = ({ catalog, it, only }: Choice) => catalog.allowed !== "yes" || suggested || (only && link.fresh) ||
    it.props.some(prop => prop.required || !it.route);
  const [choice, choose] = useState(chosen);
  const [given, give] = useState(link.given);
  const [step, go] = useState<Step>(() => ({ is: chosen && asks(chosen) ? "asking" : "opening" }));
  const form = useRef<HTMLFormElement>(null);
  const answer = useRef<Yes>(undefined);
  const sending = useRef(false), agreed = useRef(false);
  const live = useRef(true);
  const name = useAppName(projectId);
  // The whole app draws any page, so it can't say which one they asked for.
  const called = choice && !("route" in wanted && choice.it.app) ? title(choice.it) : "route" in wanted ? pageTitle(wanted.route) : title(wanted);

  async function open() {
    if (sending.current) return;
    sending.current = true;
    go({ is: "opening" });
    try {
      const yes = answer.current;
      // Values somebody put in the link are the owner's to check, and starting over makes another design every time.
      const found = !yes && (suggested || (link.fresh && !choice))
        ? { catalog: await post({ action: "catalog", projectId, ...("route" in wanted ? wanted : { words: wanted.file.slice(0, 200) }) }) as Catalog }
        : await post({ action: "build", projectId, ...("route" in wanted ? wanted : { entry: wanted }), ...(link.fresh ? { fresh: true } : {}), ...yes }) as Opened;
      if (!live.current) return;
      if ("designId" in found) return onOpened(found, called);
      const { catalog } = found;
      const it = catalog.candidates.find(c => "route" in wanted ? c.id === catalog.requestedPage : c.file === wanted.file && c.name === wanted.name);
      if (it && !it.problem) {
        choose({ catalog, it });
        return go({ is: "asking" });
      }
      endWait();
      if ("route" in wanted) return onList({ catalog, route: wanted.route, page: it });
      go({ is: "stuck", why: it?.problem ?? changedSelection });
    } catch (error) {
      endWait();
      if (live.current) go({ is: "stuck", why: ownerReason(error, "build") });
    } finally { sending.current = false; }
  }
  const start = useEffectEvent(() => { if (step.is === "opening") void open(); });
  useEffect(() => {
    let on = live.current = true;
    queueMicrotask(() => { if (on) start(); });
    return () => { on = live.current = false; };
  }, []);

  function agree(event: FormEvent) {
    event.preventDefault();
    // The movement can start a second press late, after the first has already failed.
    if (agreed.current) return;
    agreed.current = true;
    const { catalog, it } = choice!;
    answer.current = { runs: catalog.key, props: readValues(form.current!, it.props, given) };
    give(answer.current.props);
    grow(() => {
      agreed.current = false;
      resumeWait();
      void open();
    });
  }

  if (step.is === "opening") return <Opening query={query} title={called} image={image} whole={"route" in wanted || !!choice?.it.route} pages={pages} />;
  if (step.is === "stuck") return <Status alert visit={visit}>
    <h1>{called} didn’t open</h1>
    <p>{step.why}</p>
    {step.why !== changedSelection && <button onClick={() => void open()}>Try again</button>}
    {!!choice?.it.props.length && <button onClick={() => go({ is: "asking" })}>Change the values</button>}
    <button onClick={() => onList()}>{step.why === changedSelection ? "Choose it again" : "Choose another page"}</button>
  </Status>;

  const { catalog, it } = choice!;
  const ask = catalog.allowed !== "yes", changed = catalog.allowed === "changed";
  const what = ask && <WhatRuns runs={catalog} open={changed} />;
  const over = !!it.route && !it.props.length && !suggested;
  const question = <form ref={form} className={cn(card.card, over ? card.over : styles.asking)} onSubmit={agree}>
    {!over && !changed && <div className={card.picture}><Cover projectId={projectId} image={image} /></div>}
    <h1 tabIndex={-1} ref={focus}>{changed ? "What runs has changed" : "Open " + (it.route === "/" && name ? name : called)}</h1>
    {!it.route && <p className={card.file}>{it.file}</p>}
    {link.fresh && <p>This link starts a new design. The ones you have stay as they are.</p>}
    {ask && <p id="runs-line">{changed ? "Your app needs other commands or files to open now. It still runs as a private copy, and your GitHub stays as it is." : runsLine}</p>}
    <Values props={it.props} given={given} />
    {changed && what}
    <button type="submit" className={card.run} aria-describedby={ask ? "runs-line" : undefined}>{ask && it.route ? "Open my app" : "Open"}</button>
    {!changed && what}
    {chosen && <button type="button" className={card.quiet} onClick={() => onList({ catalog })}>Choose another page</button>}
  </form>;
  // A page waits behind its question. A part, or a page that needs values, has more to ask and a card to itself.
  return over ? <Opening query={query} title={called} image={image} whole pages={pages}>{question}</Opening>
    : <main className={styles.stage}><Top visit={visit} title={called} />{question}</main>;
}
