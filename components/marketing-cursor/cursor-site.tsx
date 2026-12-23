import Link from "next/link";
import { LogoMark } from "@/components/marketing-v2/logo-mark";
import { IdeaDemo } from "@/components/marketing-cursor/idea-demo";
import { LookRightDemo } from "@/components/marketing-cursor/look-right-demo";
import { JoinWaitlistButton, WaitlistProvider } from "@/components/marketing-cursor/waitlist-dialog";

const wrap = "mx-auto max-w-[1200px] px-5 md:px-10";
const section = "py-20 md:py-32";
const heading = "text-[30px] font-medium leading-[1.12] tracking-[-0.035em] text-balance md:text-[40px]";
const lead = "max-w-[34em] text-[16px] leading-[1.55] text-shell-secondary text-pretty md:text-[17px]";
const textLink = "shell-focus inline-flex min-h-11 items-center rounded-md underline-offset-4 hover:underline";

const STEPS = [
  {
    picture: "ask",
    title: "Point at it",
    body: "Click a part of your running app and say what you’d like to see, in your own words.",
    alt: "A form of beat settings is outlined in a running app. A small box beside it reads: I want to play it, not fill in a form.",
  },
  {
    picture: "shape",
    title: "Shape it",
    body: "Try each idea your agent makes, in place. If it added something to adjust, drag until it’s right.",
    alt: "The form is now a grid of lit pads. A label beside the pointer reads Corners 14px.",
  },
  {
    picture: "keep",
    title: "Keep it",
    body: "The idea you keep is in your code, with your numbers written in. If you edit a file while an idea is in it, Studio leaves your edit there and asks which version to keep.",
    alt: "A bar under the card reads: Kept A, Pads. It’s in app.css and beat-card.jsx. An Undo button sits beside it.",
  },
] as const;

const RECORD = [
  ["You asked", "I want to play it, not fill in a form"],
  ["You approved", "Pads"],
  ["You passed over", "One wheel, A rack"],
  ["Why", "You can play it without reading it"],
] as const;

const FACTS = [
  ["Your agent", "For ideas in the running app, use an agent that can run commands and edit files on your computer, such as Claude Code, Codex or Cursor. The canvas connects to agents over MCP."],
  ["Your app", "Studio can often find the source file in React development builds, such as Next.js and Vite, and sometimes the exact line. In other apps, your agent looks for the place."],
  ["Your GitHub", "A repository you connect is read-only for Studio. Ideas in the running app change the files on your computer instead. Company repositories aren’t supported yet."],
  ["Your computer", "Ideas in the running app need Git, Node 20 or later, and Chrome or Edge. So far we’ve tested them in Chrome on Linux."],
  ["Your choices", "Designs you approve on the canvas are saved in Studio. Ideas you keep in the running app go into your code, but Studio doesn’t save those choices yet."],
  ["Your privacy", "Trying an idea doesn’t upload your app’s files or pictures to Studio. Your coding agent may send them to the company that runs its model."],
] as const;

function Wordmark() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      <span className="studio-os-wordmark text-[16px]">studio OS</span>
    </span>
  );
}

export function CursorSite() {
  return (
    <WaitlistProvider>
      <div data-surface="shell" className="relative z-1 min-h-screen bg-shell-page text-shell-text antialiased">
        {/* Outside main so it counts as the page's banner. It lies over the first column of the sample. */}
        <header className="absolute inset-x-0 top-0 z-3 flex h-16 items-center justify-between px-5 md:px-10 lg:right-auto lg:h-[76px] lg:w-[max(400px,35%)] lg:px-12">
          <Link href="/" aria-label="Studio OS home" className={textLink}>
            <Wordmark />
          </Link>
          <Link href="/auth/login" className={`${textLink} text-[14px] font-medium`}>
            Sign in
          </Link>
        </header>
        <main>
          <IdeaDemo>
            <div className="grid justify-items-start gap-4 px-5 pb-8 pt-22 md:px-10 md:pb-12 lg:px-12 lg:pt-30">
              <h1 className="text-[44px] font-medium leading-[1.04] tracking-[-0.045em] text-balance xl:text-[54px]">Build software, visually.</h1>
              <p className="text-[19px] font-medium text-shell-text leading-[1.3] tracking-[-0.015em] text-balance xl:text-[22px]">With the coding agent you already love.</p>
              <p className="mt-1 max-w-[30em] text-[16px] leading-normal text-shell-secondary text-pretty xl:text-[17px]">
                Point at a part of your running app and ask your coding agent for three ideas. Try them in place and keep the one that looks right.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-[18px] gap-y-3">
                <JoinWaitlistButton />
                <span className="text-[14px] text-shell-secondary">For Claude Code, Codex and Cursor</span>
              </div>
            </div>
          </IdeaDemo>

          <section aria-labelledby="how-title" id="how-it-works" className={section}>
            <div className={wrap}>
              <h2 id="how-title" className={`${heading} max-w-[14em]`}>
                Change your app by pointing at it.
              </h2>
              <p className={`${lead} mt-4`}>
                Open a web app from a local Git folder, with files Studio can change and a dev server that reloads by itself. Your coding agent runs Studio’s helper and writes the ideas.
              </p>
              <ol className="mt-10 grid gap-12 md:mt-16 md:grid-cols-3 md:gap-6">
                {STEPS.map(({ picture, title, body, alt }) => (
                  <li key={picture}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- already sized and compressed */}
                    <img src={`/landing/${picture}.webp`} alt={alt} width={800} height={600} loading="lazy" className="h-auto w-full rounded-card" />
                    <h3 className="mt-5 text-[18px] font-medium tracking-[-0.015em]">{title}</h3>
                    <p className="mt-1.5 text-[15px] leading-[1.55] text-shell-secondary text-pretty">{body}</p>
                  </li>
                ))}
              </ol>
            </div>
          </section>

          <section aria-labelledby="right-title" id="does-this-look-right" className={`${section} pt-0 md:pt-0`}>
            <div className={wrap}>
              <h2 id="right-title" className={heading}>
                Does this look right?
              </h2>
              <p className={`${lead} mb-10 mt-4 md:mb-14`}>
                Approve a design on the canvas and ask your agent to build it. Then show Studio the result. It compares a picture of that screen with the one you approved, marks where they differ, and asks you.
              </p>
              <LookRightDemo />
              <p className="mt-4 text-[13px] text-shell-secondary">Try a sample. It uses the same app as above.</p>
            </div>
          </section>

          <section aria-labelledby="why-title" id="choices" className={`${section} bg-shell-surface`}>
            <div className={`${wrap} grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-20`}>
              <div className="self-start lg:sticky lg:top-24">
                <h2 id="why-title" className={heading}>
                  It remembers what you chose, and why.
                </h2>
                <p className={`${lead} mt-4`}>
                  The canvas is a separate place, on Studio’s website, to compare ideas side by side. When you approve one, Studio saves a short record of it, with your reason if you give one. Your agent can read your latest choices before the next change.
                </p>
              </div>
              <figure>
                <div className="grid grid-cols-2 gap-3 sm:gap-4">
                  {(["a", "b", "c"] as const).map((id) => (
                    // eslint-disable-next-line @next/next/no-img-element -- already sized and compressed
                    <img
                      key={id}
                      src={`/landing/card-${id}.webp`}
                      alt={{ a: "Pads: four rows of eight pads, with the playing ones lit blue.", b: "One wheel: a black dial that sets the tempo.", c: "A rack: four knobs with colored rings." }[id]}
                      width={615}
                      height={360}
                      loading="lazy"
                      className={id === "a" ? "col-span-2 h-auto w-full rounded-card outline-2 outline-offset-4 outline-accent" : "h-auto w-full rounded-panel ring-1 ring-shell-hairline"}
                    />
                  ))}
                </div>
                <dl className="mt-8 divide-y divide-shell-hairline">
                  {RECORD.map(([term, words]) => (
                    <div key={term} className="grid gap-x-6 gap-y-0.5 py-3 text-[15px] leading-normal sm:grid-cols-[9rem_1fr]">
                      <dt className="text-shell-secondary">{term}</dt>
                      <dd>{words}</dd>
                    </div>
                  ))}
                </dl>
                <figcaption className="mt-3 text-[13px] text-shell-secondary">An example from the sample app on this page.</figcaption>
              </figure>
            </div>
          </section>

          <section aria-labelledby="facts-title" id="good-to-know" className={section}>
            <div className={wrap}>
              <h2 id="facts-title" className={heading}>
                Good to know
              </h2>
              <dl className="mt-10 grid gap-x-10 gap-y-10 sm:grid-cols-2 md:mt-14 lg:grid-cols-3 lg:gap-y-14">
                {FACTS.map(([term, words]) => (
                  <div key={term}>
                    <dt className="text-[16px] font-medium tracking-[-0.01em]">{term}</dt>
                    <dd className="mt-1.5 text-[15px] leading-[1.55] text-shell-secondary text-pretty">{words}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>

          <section aria-labelledby="join-title" className={`${section} bg-shell-surface`}>
            <div className={`${wrap} grid justify-items-start gap-4`}>
              <h2 id="join-title" className="text-[40px] font-medium leading-[1.04] tracking-[-0.045em] text-balance md:text-[54px]">
                For designers who build.
              </h2>
              <p className={`${lead} mb-3`}>Bring a web app that runs on your computer, and your coding agent.</p>
              <JoinWaitlistButton />
            </div>
          </section>
        </main>

        <footer className="border-t border-shell-hairline bg-shell-surface">
          <div className={`${wrap} flex flex-wrap items-center justify-between gap-x-8 gap-y-4 py-8 text-[14px]`}>
            <Wordmark />
            <div className="flex items-center gap-6">
              <Link href="/privacy" className={textLink}>
                Privacy
              </Link>
              <Link href="/auth/login" className={textLink}>
                Sign in
              </Link>
              <span className="text-shell-secondary">© 2026 Studio OS</span>
            </div>
          </div>
        </footer>
      </div>
    </WaitlistProvider>
  );
}
