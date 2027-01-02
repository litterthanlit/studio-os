"use client";

import * as React from "react";
import { ChevronRight } from "lucide-react";
import { Picture } from "@/app/cloud/editor/Opening";
import { runsLine, WhatRuns } from "@/app/cloud/editor/WhatRuns";
import card from "@/app/cloud/editor/card.module.css";
import type { useRepoSetup } from "@/components/new-project/useRepoSetup";
import { appName } from "@/lib/editor/cloud/pages";
import { SIGN_IN_MESSAGE } from "@/lib/repo/repo-picker";
import { importNotice } from "@/lib/repo/setup-requests";
import { setupProgress, type SetupState } from "@/lib/repo/setup-steps";

/** What Studio is doing, how far the line gets while it does, and in how many seconds. */
function stepOf({ steps }: SetupState): [words: string, reach: number, seconds: number] {
  if (steps.read.status === "active") return ["Reading your code…", 0.45, 14];
  if (steps.capture.status === "active") return ["Taking pictures of your pages…", 0.8, 24];
  return ["Saving your project…", 0.94, 16];
}

type Setup = ReturnType<typeof useRepoSetup>;

/** "Which app?" when the repo holds several. Then one card, from reading the code to the button that opens the app. */
export function RepoSetupProgress({ setup, label, root, headingRef, github, back, onOpen }: {
  setup: Setup;
  /** The repo (owner/name) or folder being read, and the app's own folder in it. */
  label: string;
  root?: string;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  /** The way to fix access, when that is what stopped the import. */
  github: { action: { label: string; busy: boolean; onClick: () => void } | null; notice: string | null; error: string | null };
  back: () => void;
  /** To the running app, or to the canvas. `picture` shows the page as it was last seen, and `alone` that no other page has one. */
  onOpen: (editor: boolean, picture?: string, alone?: boolean) => void;
}) {
  const { phase, state, analysis, opens, error, checkingOpen } = setup;
  const heading = { id: "new-project-title", ref: headingRef, tabIndex: -1 } as const;
  const warnings = state.warnings ?? [];

  if (phase === "choose") return <div className="flex flex-col gap-6">
    <div className="flex flex-col gap-1.5">
      <h2 {...heading} className="text-[22px] font-medium leading-tight text-shell-text outline-none">Which app?</h2>
      <p className="text-[14px] text-shell-secondary [overflow-wrap:anywhere]">Pick a project in {label}.</p>
    </div>
    {!!warnings.length && <div className="text-[14px] leading-relaxed text-shell-text">
      {warnings.map(note => <p key={note} role="status">{note}</p>)}
    </div>}
    <ul className="flex flex-col">
      {state.appRoots!.map(path => <li key={path || "."} className="border-b border-shell-hairline last:border-b-0">
        <button type="button" onClick={() => setup.chooseRoot(path)}
          className="shell-focus flex min-h-12 w-full items-center justify-between gap-3 rounded-panel px-2 py-2.5 text-left transition-colors hover:bg-shell-hover">
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-medium">{path ? appName(path) : "Repository root"}</span>
            {path && <span className="block truncate text-[12px] text-shell-secondary">{path}</span>}
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-shell-secondary" />
        </button>
      </li>)}
    </ul>
    <button type="button" onClick={back} className="shell-focus flex min-h-11 items-center self-start rounded-panel px-1 text-[13px] text-shell-secondary hover:text-shell-text">← Back to repos</button>
  </div>;

  const name = analysis?.suggestedName ?? appName(root || label);
  const working = phase === "progress";
  const [words, reach, seconds] = stepOf(state);
  const page = opens?.is === "page" ? opens : undefined;
  // Only ever the page they are about to see. Another page's picture would promise the wrong one.
  const shown = page?.route ?? "/", picture = state.pages.find(it => it.path === shown)?.imageUrl;
  const alone = !state.pages.some(it => it.imageUrl && it.path !== shown);
  const canvas = phase === "ready" && (!opens || opens.is === "nothing");
  const asks = page && page.runs.allowed !== "yes";
  const notes = working ? [words] : [
    page?.why,
    opens?.is === "parts" && "Its pages get their content from your server, which Studio doesn’t run. You can open the parts they are made of.",
    opens?.is === "nothing" && opens.why,
    analysis && importNotice(analysis, state.pages, !!opens),
    ...warnings,
  ].filter((note): note is string => !!note);

  return <div className={card.card}>
    <div className={card.picture}>
      <Picture image={picture} identity={[label, root].filter(Boolean).join("/")} playing={working} />
      {working && <i className={card.line} role="progressbar" aria-label="Project setup" aria-valuenow={Math.round(setupProgress(state) * 100)}
        style={{ "--reach": reach, "--pace": seconds + "s" } as React.CSSProperties} />}
    </div>
    <h2 {...heading}>{error ? "Couldn’t open this project" : opens?.is === "nothing" ? `Studio can’t open ${name} yet` : name}</h2>
    {error ? <p role="alert">{error.message}</p> : <div role="status">
      {notes.map(note => <p key={note}>{note}</p>)}
      {asks && <p id="runs-line">{runsLine}</p>}
    </div>}

    {error ? <>
      {error.message === SIGN_IN_MESSAGE ? <a className={card.run} href="/auth/login?next=/home">Sign in</a>
        : error.action === "retry" ? <button type="button" className={card.run} onClick={setup.retry}>Try again</button>
        : github.action && <button type="button" className={card.run} disabled={github.action.busy} onClick={github.action.onClick}>
          {github.action.busy ? "Connecting to GitHub…" : github.action.label}</button>}
      {github.error && <p role="alert">{github.error}</p>}
      {github.notice && <p role="status">{github.notice}</p>}
      <button type="button" className={card.quiet} onClick={back}>Back to repos</button>
    </> : working ? <button type="button" className={card.quiet} onClick={back}>Cancel</button> : <>
      <button type="button" className={card.run} disabled={checkingOpen} aria-describedby={asks ? "runs-line" : undefined}
        onClick={() => onOpen(!canvas, picture, alone)}>
        {checkingOpen ? "Checking…" : canvas ? "Open the canvas" : opens?.is === "parts" ? "Choose a part" : "Open my app"}</button>
      {asks && <WhatRuns runs={page.runs} />}
      {!canvas && <button type="button" className={card.quiet} disabled={checkingOpen} onClick={() => onOpen(false)}>Open the canvas instead</button>}
    </>}
  </div>;
}
