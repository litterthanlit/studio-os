import Link from "next/link";
import { LogoMark } from "@/components/marketing-v2/logo-mark";
import { IdeaDemo } from "@/components/marketing-cursor/idea-demo";
import { LookRightDemo } from "@/components/marketing-cursor/look-right-demo";
import { JoinWaitlistButton, WaitlistProvider } from "@/components/marketing-cursor/waitlist-dialog";

const wrap = "mx-auto w-full max-w-[1200px] px-5 md:px-10 xl:px-0";
const section = "pt-24 md:pt-36";
const heading = "text-[28px] font-medium leading-[1.15] tracking-[-0.03em] text-balance md:text-[36px]";
const lead = "max-w-[34em] text-[16px] leading-[1.55] text-shell-secondary text-pretty";
const textLink = "shell-focus inline-flex min-h-11 items-center rounded-md underline-offset-4 hover:underline";

const STEPS = [
  ["Point", "Click a part of your running app and say what you want, in your own words."],
  ["Shape", "Switch between ideas in place. Drag a value until it looks right."],
  ["Keep", "The one you keep is in your code, with your numbers written in."],
] as const;

const PICKED = [
  ["a", "Pads", "Approved"],
  ["b", "One wheel", "Passed over"],
  ["c", "A rack", "Passed over"],
] as const;

const RECORD = [
  ["You asked", "I want to play it, not fill in a form"],
  ["Why", "You can play it without reading it"],
] as const;

const NEEDS = [
  ["Your agent", "Claude Code, Codex, Cursor or another agent that can run commands and edit files on your computer."],
  ["Your app", "A web app in a local Git folder, with a dev server that reloads by itself. Finding the right file works best in React, for example with Next.js or Vite."],
  ["Your computer", "Node 20 or later, and Chrome or Edge. So far we’ve tested ideas in the running app in Chrome on Linux."],
  ["Your code", "Ideas change the files on your computer, not on GitHub. Trying one doesn’t upload your files or pictures to Studio. Your agent may send them to the company that runs its model."],
  ["Not yet", "Company GitHub repositories. Studio also doesn’t save the ideas you keep in the running app to your past choices yet, only the designs you approve on the canvas."],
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
        <header className={`${wrap} flex h-16 items-center justify-between`}>
          <Link href="/" aria-label="Studio OS home" className={textLink}>
            <Wordmark />
          </Link>
          <Link href="/auth/login" className={`${textLink} text-[14px] font-medium`}>
            Sign in
          </Link>
        </header>

        <main>
          <div className={`${wrap} grid gap-6 pb-10 pt-8 md:pt-12 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-end lg:gap-10`}>
            <h1 className="text-[34px] font-medium leading-[1.12] tracking-[-0.04em] md:text-[44px]">
              Build software, visually.
              <span className="block text-shell-secondary text-balance">With the coding agent you already love.</span>
            </h1>
            <div className="grid justify-items-start gap-5">
              <p className={lead}>Point at a part of your running app and ask for three ideas. Shape one in place, keep it, and it’s in your code.</p>
              <JoinWaitlistButton />
            </div>
          </div>

          <div className="mx-auto w-full max-w-[1200px] px-3 md:px-10 xl:px-0">
            <IdeaDemo />
          </div>

          <ol className={`${wrap} grid gap-6 pt-10 md:grid-cols-3 md:gap-10`}>
            {STEPS.map(([title, body]) => (
              <li key={title}>
                <h2 className="text-[15px] font-medium">{title}</h2>
                <p className="mt-1 max-w-[30em] text-[15px] leading-[1.55] text-shell-secondary text-pretty">{body}</p>
              </li>
            ))}
          </ol>

          <section aria-labelledby="right-title" id="does-this-look-right" className={`${wrap} ${section}`}>
            <h2 id="right-title" className={heading}>Does this look right?</h2>
            <p className={`${lead} mb-10 mt-3`}>
              Approve a design on Studio’s canvas and your agent builds it. Studio compares a picture of the result with the one you approved, marks the differences and asks you.
            </p>
            <LookRightDemo />
          </section>

          <section aria-labelledby="why-title" id="choices" className={`${wrap} ${section} grid gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-16`}>
            <div>
              <h2 id="why-title" className={heading}>It remembers what you chose, and why.</h2>
              <p className={`${lead} mt-3`}>
                When you approve a design, Studio saves what you asked for, what you passed over and your reason, if you give one. Your agent can read it before the next change.
              </p>
            </div>
            <figure className="rounded-sheet bg-shell-surface p-4 shadow-shell-panel sm:p-6">
              <ul className="grid grid-cols-3 gap-2 sm:gap-4">
                {PICKED.map(([id, name, outcome]) => (
                  <li key={id} className="min-w-0">
                    {/* eslint-disable-next-line @next/next/no-img-element -- already sized and compressed */}
                    <img
                      src={`/landing/card-${id}.webp`}
                      alt=""
                      width={640}
                      height={330}
                      loading="lazy"
                      className={id === "a" ? "h-auto w-full rounded-[6px] outline-2 outline-offset-3 outline-accent" : "h-auto w-full rounded-[6px]"}
                    />
                    <p className="mt-3 text-[14px] font-medium leading-snug text-shell-text">{name}</p>
                    <p className="text-[13px] leading-snug text-shell-secondary">{outcome}</p>
                  </li>
                ))}
              </ul>
              <dl className="mt-6 divide-y divide-shell-hairline border-t border-shell-hairline">
                {RECORD.map(([term, words]) => (
                  <div key={term} className="grid gap-x-6 py-3 text-[15px] leading-normal sm:grid-cols-[8rem_1fr]">
                    <dt className="text-shell-secondary">{term}</dt>
                    <dd>{words}</dd>
                  </div>
                ))}
              </dl>
              <figcaption className="border-t border-shell-hairline pt-3 text-[13px] text-shell-secondary">An example, from the sample app on this page.</figcaption>
            </figure>
          </section>

          <section aria-labelledby="needs-title" id="what-you-need" className={`${wrap} ${section} grid gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-16`}>
            <h2 id="needs-title" className={heading}>What you need</h2>
            <dl className="divide-y divide-shell-hairline border-y border-shell-hairline">
              {NEEDS.map(([term, words]) => (
                <div key={term} className="grid gap-x-6 gap-y-1 py-5 text-[15px] leading-[1.55] sm:grid-cols-[8rem_1fr]">
                  <dt className="font-medium">{term}</dt>
                  <dd className="text-shell-secondary text-pretty">{words}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-labelledby="join-title" className={`${wrap} ${section} grid justify-items-start gap-6 pb-24 md:pb-36`}>
            <h2 id="join-title" className="text-[34px] font-medium leading-[1.12] tracking-[-0.04em] md:text-[44px]">
              For designers who build.
            </h2>
            <JoinWaitlistButton />
          </section>
        </main>

        <footer className="border-t border-shell-hairline">
          <div className={`${wrap} flex flex-wrap items-center justify-between gap-x-8 gap-y-2 py-6 text-[14px]`}>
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
