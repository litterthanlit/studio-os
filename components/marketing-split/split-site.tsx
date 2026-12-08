"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { MotionConfig, motion } from "framer-motion";
import {
  Frame,
  Hand,
  MessageCircle,
  MousePointer2,
  Square,
  Type,
} from "lucide-react";
import { LogoMark } from "@/components/marketing-v2/logo-mark";
import { WaitlistProvider, useWaitlist } from "@/components/marketing-split/waitlist-dialog";
import { cn } from "@/lib/utils";

const ease = [0.22, 1, 0.36, 1] as const;

const panel =
  "rounded-[16px] bg-[var(--ed-panel)] shadow-[var(--ed-shadow-panel)]";
const group = "rounded-[10px] bg-[var(--ed-group)]";
const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--ed-canvas)]";
const btnInk = cn(
  "inline-flex h-10 items-center rounded-[8px] bg-[var(--ed-ink)] px-4 text-[14px] font-medium text-[var(--ed-ink-text)] transition-opacity hover:opacity-85 active:opacity-75",
  focusRing,
);
const btnPanel = cn(
  "inline-flex h-10 items-center rounded-[8px] bg-[var(--ed-panel)] px-4 text-[14px] font-medium text-[var(--ed-text)] shadow-[var(--ed-shadow-row)] transition-colors hover:bg-[var(--ed-group)]",
  focusRing,
);

const STEPS = [
  {
    n: "01",
    title: "Drop references",
    body: "Screenshots, sites, Pinterest boards. Studio OS reads hierarchy, rhythm and palette.",
    visual: <StepReferences />,
  },
  {
    n: "02",
    title: "Compile your taste",
    body: "Your habits become tokens and rules, so every generation stays in your lane.",
    visual: <StepTaste />,
  },
  {
    n: "03",
    title: "Edit and ship",
    body: "Refine on a real canvas, then export HTML or push straight to your repo.",
    visual: <StepShip />,
  },
] as const;

export function SplitSite() {
  return (
    <WaitlistProvider>
      <MotionConfig reducedMotion="user">
        <SplitSiteContent />
      </MotionConfig>
    </WaitlistProvider>
  );
}

function SplitSiteContent() {
  const { openWaitlist } = useWaitlist();
  return (
    <div className="min-h-screen bg-[var(--ed-canvas)] bg-[radial-gradient(var(--ed-canvas-dot)_1px,transparent_1px)] bg-[length:24px_24px] text-[var(--ed-text)] selection:bg-[var(--ed-accent-tint)]">
      <Nav onWaitlist={openWaitlist} />

      <main>
        <section aria-labelledby="hero-title" className="px-4 pt-32 md:px-8 md:pt-40">
          <div className="mx-auto max-w-[1080px]">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, ease }}
              className="max-w-[640px]"
            >
              <h1
                id="hero-title"
                className="text-[clamp(2.25rem,5.5vw,3.75rem)] font-medium leading-[1.02] tracking-[-0.04em]"
              >
                Your references in.
                <br />
                <span className="text-[var(--ed-text-muted)]">Your taste out.</span>
              </h1>
              <p className="mt-5 max-w-[440px] text-[16px] leading-[1.55] text-[var(--ed-text-secondary)]">
                Studio OS turns a moodboard into a design system, a canvas and code you own.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <button type="button" onClick={openWaitlist} className={btnInk}>
                  Join the waitlist
                </button>
                <Link href="/auth/login" className={btnPanel}>
                  Sign in
                </Link>
              </div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, ease, delay: 0.08 }}
              className="mt-14 md:mt-20"
            >
              <EditorPreview />
            </motion.div>
          </div>
        </section>

        <section id="how" aria-labelledby="how-title" className="scroll-mt-24 px-4 py-28 md:px-8 md:py-36">
          <div className="mx-auto max-w-[1080px]">
            <h2 id="how-title" className="max-w-[520px] text-[clamp(1.5rem,3vw,2rem)] font-medium leading-[1.15] tracking-[-0.03em]">
              Three steps. One loop.
            </h2>
            <ol className="mt-10 grid gap-4 md:grid-cols-3">
              {STEPS.map((s) => (
                <li key={s.n} className={cn(panel, "p-2")}>
                  <div className={cn(group, "flex h-[168px] items-center justify-center overflow-hidden")} aria-hidden>
                    {s.visual}
                  </div>
                  <div className="px-3 pb-3 pt-4">
                    <p className="font-mono text-[11px] text-[var(--ed-text-muted)]">{s.n}</p>
                    <h3 className="mt-1 text-[15px] font-medium">{s.title}</h3>
                    <p className="mt-1.5 text-[14px] leading-[1.5] text-[var(--ed-text-muted)]">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="cta-title" className="px-4 pb-24 md:px-8">
          <div className={cn(panel, "mx-auto flex max-w-[1080px] flex-col items-start gap-6 p-8 md:flex-row md:items-center md:justify-between md:p-10")}>
            <div>
              <h2 id="cta-title" className="text-[clamp(1.5rem,3vw,2rem)] font-medium leading-[1.15] tracking-[-0.03em]">
                Design like yourself, faster.
              </h2>
              <p className="mt-2 text-[15px] text-[var(--ed-text-muted)]">Free during early access. Invites roll out weekly.</p>
            </div>
            <button type="button" onClick={openWaitlist} className={btnInk}>
              Join the waitlist
            </button>
          </div>
        </section>
      </main>

      <footer className="px-4 pb-10 md:px-8">
        <div className="mx-auto flex max-w-[1080px] flex-wrap items-center justify-between gap-4 text-[13px] text-[var(--ed-text-muted)]">
          <div className="flex items-center gap-2.5">
            <LogoMark className="[&_img]:h-[18px]" />
            <span>© 2026 Studio OS</span>
          </div>
          <nav aria-label="Footer" className="flex gap-5">
            <Link href="/privacy" className={cn("rounded-[4px] hover:text-[var(--ed-text)]", focusRing)}>
              Privacy
            </Link>
            <Link href="/auth/login" className={cn("rounded-[4px] hover:text-[var(--ed-text)]", focusRing)}>
              Sign in
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

function Nav({ onWaitlist }: { onWaitlist: () => void }) {
  return (
    <header className="fixed inset-x-0 top-4 z-50 px-4 md:px-8">
      <div className={cn(panel, "mx-auto flex h-14 max-w-[1080px] items-center justify-between pl-4 pr-2")}>
        <Link href="/" aria-label="Studio OS home" className={cn("flex items-center gap-2.5 rounded-[6px]", focusRing)}>
          <LogoMark className="[&_img]:h-[22px]" />
          <span className="studio-os-wordmark font-serif text-[15px] font-medium tracking-[-0.015em]">studio OS</span>
        </Link>
        <nav aria-label="Primary" className="flex items-center gap-1">
          <a
            href="#how"
            className={cn(
              "hidden h-9 items-center rounded-[6px] px-3 text-[13px] font-medium text-[var(--ed-text-muted)] transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)] sm:inline-flex",
              focusRing,
            )}
          >
            How it works
          </a>
          <Link
            href="/auth/login"
            className={cn(
              "inline-flex h-9 items-center rounded-[6px] px-3 text-[13px] font-medium text-[var(--ed-text-muted)] transition-colors hover:bg-[var(--ed-group)] hover:text-[var(--ed-text)]",
              focusRing,
            )}
          >
            Sign in
          </Link>
          <button type="button" onClick={onWaitlist} className={cn(btnInk, "h-9 px-3.5 text-[13px]")}>
            Join waitlist
          </button>
        </nav>
      </div>
    </header>
  );
}

function EditorPreview() {
  return (
    <figure aria-label="Studio OS editor preview" className="relative">
      <div className="grid gap-3 md:grid-cols-[200px_1fr_220px]">
        <div className={cn(panel, "hidden p-2 md:block")} aria-hidden>
          <p className="px-2 pb-2 pt-1 text-[12px] font-medium">Layers</p>
          <div className={cn(group, "space-y-0.5 p-1")}>
            {["Page", "Nav", "Hero", "Heading", "Image", "Footer"].map((l, i) => (
              <div
                key={l}
                className={cn(
                  "flex h-7 items-center rounded-[6px] px-2 text-[12px]",
                  i === 3 ? "bg-[var(--ed-accent-tint)] text-[var(--ed-text)]" : "text-[var(--ed-text-muted)]",
                )}
                style={{ paddingLeft: 8 + (i > 1 && i < 5 ? 12 : 0) + (i === 3 || i === 4 ? 12 : 0) }}
              >
                {l}
              </div>
            ))}
          </div>
        </div>

        <div className="relative flex min-h-[340px] items-center justify-center px-2 py-10 md:min-h-[440px]" aria-hidden>
          <Artboard />
        </div>

        <div className={cn(panel, "hidden space-y-2 p-2 md:block")} aria-hidden>
          <p className="px-2 pb-1 pt-1 text-[12px] font-medium">Heading</p>
          <InspectorGroup label="Type">
            <Field value="Geist" wide />
            <div className="flex gap-1">
              <Field value="48" />
              <Field value="-4%" />
            </div>
          </InspectorGroup>
          <InspectorGroup label="Fill">
            <div className="flex h-7 items-center gap-2 rounded-[4px] bg-[var(--ed-field)] px-2 text-[12px]">
              <span className="h-3.5 w-3.5 rounded-[2px] bg-[#18181B]" />
              <span className="text-[var(--ed-text-secondary)]">18181B</span>
            </div>
          </InspectorGroup>
          <InspectorGroup label="Spacing">
            <div className="flex gap-1">
              <Field value="24" />
              <Field value="32" />
            </div>
          </InspectorGroup>
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 -bottom-5 flex justify-center" aria-hidden>
        <div className={cn(panel, "flex gap-1 rounded-[999px] p-1.5")}>
          {[MousePointer2, Frame, Square, Type, Hand, MessageCircle].map((Icon, i) => (
            <span
              key={i}
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded-[999px]",
                i === 0 ? "bg-[var(--ed-ink)] text-[var(--ed-ink-text)]" : "text-[var(--ed-icon)]",
              )}
            >
              <Icon className="h-4 w-4" strokeWidth={1.5} />
            </span>
          ))}
        </div>
      </div>
      <figcaption className="sr-only">
        The editor: layers on the left, a page artboard in the middle, the inspector on the right.
      </figcaption>
    </figure>
  );
}

function Artboard() {
  return (
    <div className="relative w-full max-w-[440px]">
      <p className="mb-1.5 text-[11px] text-[var(--ed-text-muted)]">Home — 1440</p>
      <div className="rounded-[4px] bg-white p-5 shadow-[var(--ed-shadow-artboard)] md:p-7">
        <div className="flex items-center justify-between">
          <span className="h-2 w-14 rounded-[2px] bg-[#18181B]" />
          <span className="flex gap-2">
            <span className="h-1.5 w-8 rounded-[2px] bg-[#D4D4D8]" />
            <span className="h-1.5 w-8 rounded-[2px] bg-[#D4D4D8]" />
          </span>
        </div>
        <div className="relative mt-8 md:mt-10">
          <p className="text-[clamp(1.35rem,3vw,1.9rem)] font-medium leading-[1.05] tracking-[-0.04em] text-[#18181B]">
            Quiet objects
            <br />
            for loud rooms.
          </p>
          <span className="absolute -inset-1.5 rounded-[2px] border border-[#4B57DB]" />
          {["-left-[9px] -top-[9px]", "-right-[9px] -top-[9px]", "-bottom-[9px] -left-[9px]", "-bottom-[9px] -right-[9px]"].map((p) => (
            <span key={p} className={cn("absolute h-[7px] w-[7px] rounded-[2px] border border-[#4B57DB] bg-white", p)} />
          ))}
        </div>
        <div className="mt-6 grid grid-cols-3 gap-2 md:mt-8">
          <span className="aspect-[4/5] rounded-[2px] bg-[#E7E5E0]" />
          <span className="aspect-[4/5] rounded-[2px] bg-[#D6D3CC]" />
          <span className="aspect-[4/5] rounded-[2px] bg-[#C9C5BC]" />
        </div>
      </div>
    </div>
  );
}

function InspectorGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={cn(group, "space-y-1 p-2")}>
      <p className="px-0.5 pb-0.5 text-[11px] text-[var(--ed-text-muted)]">{label}</p>
      {children}
    </div>
  );
}

function Field({ value, wide }: { value: string; wide?: boolean }) {
  return (
    <div
      className={cn(
        "flex h-7 items-center rounded-[4px] bg-[var(--ed-field)] px-2 text-[12px] text-[var(--ed-text-secondary)]",
        wide ? "w-full" : "flex-1",
      )}
    >
      {value}
    </div>
  );
}

function StepReferences() {
  const tiles = ["#D6D3CC", "#18181B", "#E7E5E0", "#C9C5BC"];
  return (
    <div className="relative h-[110px] w-[180px]">
      {tiles.map((c, i) => (
        <span
          key={c}
          className="absolute h-[84px] w-[68px] rounded-[4px] shadow-[var(--ed-shadow-row)]"
          style={{ background: c, left: i * 36, top: i % 2 ? 22 : 4, transform: `rotate(${(i - 1.5) * 4}deg)` }}
        />
      ))}
    </div>
  );
}

function StepTaste() {
  const rows = [
    ["Type", "Geist · tight"],
    ["Space", "8 · 24 · 64"],
    ["Color", "Neutral + 1"],
  ];
  return (
    <div className="w-[200px] space-y-1">
      {rows.map(([k, v]) => (
        <div key={k} className="flex h-8 items-center justify-between rounded-[6px] bg-[var(--ed-field)] px-2.5 text-[12px] shadow-[var(--ed-shadow-row)]">
          <span className="text-[var(--ed-text-muted)]">{k}</span>
          <span>{v}</span>
        </div>
      ))}
    </div>
  );
}

function StepShip() {
  return (
    <div className="w-[200px] rounded-[8px] bg-[var(--ed-field)] p-3 font-mono text-[11px] leading-[1.6] shadow-[var(--ed-shadow-row)]">
      <p className="text-[var(--ed-text-muted)]">{"<section>"}</p>
      <p className="pl-3">{"<h1>Quiet objects</h1>"}</p>
      <p className="text-[var(--ed-text-muted)]">{"</section>"}</p>
      <p className="mt-2 flex items-center gap-1.5 text-[var(--ed-text-secondary)]">
        <span className="h-1.5 w-1.5 rounded-[999px] bg-[#4B57DB]" />
        Pushed to main
      </p>
    </div>
  );
}
