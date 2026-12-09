"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Check, Copy, X } from "lucide-react";
import { LogoMark } from "@/components/marketing-v2/logo-mark";
import { TasteSpecimens } from "@/components/marketing-cursor/taste-specimens";
import { WaitlistProvider, useWaitlist } from "@/components/marketing-cursor/waitlist-dialog";
import { cn } from "@/lib/utils";

const ease = [0.22, 1, 0.36, 1] as const;

type ReferencePreset = {
  id: "editorial" | "airy" | "signal";
  name: string;
  typeVoice: string;
  rhythm: string;
  sizing: string;
  artboardBg: string;
  artboardText: string;
  artboardMuted: string;
  artboardBorder: string;
  accentBg: string;
  accentText: string;
  headline: string;
  subline: string;
  serif: boolean;
  html: string;
};

const REFERENCE_PRESETS: readonly ReferencePreset[] = [
  {
    id: "editorial",
    name: "Editorial",
    typeVoice: "Serif display",
    rhythm: "8 / 16 / 32",
    sizing: "Fill · Hug",
    artboardBg: "#FFFFFF",
    artboardText: "#18181B",
    artboardMuted: "#6B6B75",
    artboardBorder: "#E5E5E0",
    accentBg: "#18181B",
    accentText: "#FFFFFF",
    headline: "Quiet architecture for modern teams.",
    subline: "Built around proportion, contrast, and deliberate pace.",
    serif: true,
    html: `<section style="padding:48px;background:#FFFFFF;color:#18181B;font-family:'Noto Serif',serif">
  <h1 style="font-size:36px;line-height:1.1;margin:0 0 12px">Quiet architecture for modern teams.</h1>
  <p style="font-family:Geist,sans-serif;font-size:15px;color:#6B6B75;margin:0 0 24px">Built around proportion, contrast, and deliberate pace.</p>
  <a href="#" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#18181B;color:#FFFFFF;font-size:14px">Get started</a>
</section>`,
  },
  {
    id: "airy",
    name: "Airy",
    typeVoice: "Geist medium",
    rhythm: "12 / 24 / 48",
    sizing: "Fill · Fixed",
    artboardBg: "#FAFAF8",
    artboardText: "#18181B",
    artboardMuted: "#52525B",
    artboardBorder: "#E5E5E0",
    accentBg: "#4B57DB",
    accentText: "#FFFFFF",
    headline: "Space that lets the work breathe.",
    subline: "Soft daylight surfaces with one clear point of focus.",
    serif: false,
    html: `<section style="padding:56px;background:#FAFAF8;color:#18181B;font-family:Geist,sans-serif">
  <h1 style="font-size:34px;font-weight:500;letter-spacing:-0.025em;margin:0 0 12px">Space that lets the work breathe.</h1>
  <p style="font-size:15px;color:#52525B;margin:0 0 24px">Soft daylight surfaces with one clear point of focus.</p>
  <a href="#" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#4B57DB;color:#FFFFFF;font-size:14px">Explore</a>
</section>`,
  },
  {
    id: "signal",
    name: "Signal",
    typeVoice: "Geist tight",
    rhythm: "4 / 12 / 24",
    sizing: "Fixed · Hug",
    artboardBg: "#111113",
    artboardText: "#F4F4F5",
    artboardMuted: "#A1A1AA",
    artboardBorder: "#2A2A2E",
    accentBg: "#F4F4F5",
    accentText: "#111113",
    headline: "Precision instruments, zero noise.",
    subline: "High-contrast surfaces tuned for dense, fast workflows.",
    serif: false,
    html: `<section style="padding:40px;background:#111113;color:#F4F4F5;font-family:Geist,sans-serif">
  <h1 style="font-size:32px;font-weight:500;letter-spacing:-0.03em;margin:0 0 12px">Precision instruments, zero noise.</h1>
  <p style="font-size:15px;color:#A1A1AA;margin:0 0 24px">High-contrast surfaces tuned for dense, fast workflows.</p>
  <a href="#" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#F4F4F5;color:#111113;font-size:14px">Open workspace</a>
</section>`,
  },
];

function ReferenceThumbnail({ id }: { id: ReferencePreset["id"] }) {
  if (id === "editorial") {
    return (
      <div className="flex h-full w-full flex-col justify-between bg-[#FAFAF8] p-2">
        <div className="flex items-center justify-between border-b border-[#E5E5E0] pb-1">
          <span
            className="text-[11px] leading-none text-[#18181B]"
            style={{ fontFamily: '"Noto Serif", Georgia, serif' }}
          >
            Aa
          </span>
          <span className="h-1 w-5 rounded-full bg-[#D4D4CE]" />
        </div>
        <div className="grid grid-cols-[1.2fr_0.8fr] items-end gap-1.5 pt-1.5">
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-[1px] bg-[#18181B]" />
            <div className="h-1.5 w-3/4 rounded-[1px] bg-[#18181B]/75" />
            <div className="h-1 w-2/3 rounded-[1px] bg-[#A1A1AA]" />
          </div>
          <div className="aspect-square w-full rounded-[3px] bg-[linear-gradient(135deg,#E7E5E0,#C9C5BC)]" />
        </div>
      </div>
    );
  }

  if (id === "airy") {
    return (
      <div className="flex h-full w-full flex-col justify-between bg-[#F4F4F2] p-2">
        <div className="flex items-center gap-1 rounded-[4px] bg-white p-1 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <span className="h-2.5 flex-1 rounded-[2px] bg-[#4B57DB]" />
          <span className="h-2.5 flex-1 rounded-[2px] bg-[#F4F4F5]" />
          <span className="h-2.5 flex-1 rounded-[2px] bg-[#F4F4F5]" />
        </div>
        <div className="space-y-1 rounded-[4px] bg-white p-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <div className="flex items-center justify-between">
            <span className="h-1 w-7 rounded-full bg-[#18181B]/70" />
            <span className="h-1 w-4 rounded-full bg-[#4B57DB]" />
          </div>
          <div className="flex items-center justify-between">
            <span className="h-1 w-9 rounded-full bg-[#A1A1AA]" />
            <span className="h-1 w-3 rounded-full bg-[#D4D4D8]" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col justify-between bg-[#111113] p-2">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[8px] leading-none text-[#F4F4F5]">01</span>
        <span className="h-1.5 w-1.5 rounded-full bg-[#4B57DB]" />
      </div>
      <div className="space-y-1.5">
        <div className="h-1.5 w-3/4 rounded-[1px] bg-[#F4F4F5]" />
        <div className="h-1 w-full rounded-full bg-[#2A2A2E]">
          <div className="h-1 w-2/3 rounded-full bg-[#4B57DB]" />
        </div>
        <div className="flex gap-1">
          <span className="h-2.5 flex-1 rounded-[2px] bg-[#1E1E22]" />
          <span className="h-2.5 flex-1 rounded-[2px] bg-[#1E1E22]" />
        </div>
      </div>
    </div>
  );
}

function ReferencesDemo() {
  const [chips, setChips] = useState(["Editorial", "Airy", "Signal"]);
  return (
    <div className="w-full max-w-[240px] rounded-[10px] border border-dashed border-[#C9C9C4] bg-white/60 p-3">
      <p className="text-[12px] text-[#6C6C76]">Drop images, URLs or a board</p>
      <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Added references">
        {chips.map((c) => (
          <li key={c}>
            <button
              type="button"
              onClick={() => setChips((all) => (all.length > 1 ? all.filter((x) => x !== c) : all))}
              aria-label={`Remove ${c}`}
              className="inline-flex h-7 items-center gap-1.5 rounded-full bg-white pl-2.5 pr-2 text-[12px] font-medium text-[#18181B] shadow-[0_1px_2px_rgba(0,0,0,0.05)] transition-colors hover:bg-[#F5F5F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55"
            >
              {c}
              <X className="h-3 w-3 text-[#71717A]" strokeWidth={2} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-3 font-mono text-[11px] text-[#6C6C76]" aria-live="polite">
        {chips.length} {chips.length === 1 ? "reference" : "references"} · rhythm, type, palette
      </p>
    </div>
  );
}

const SIZING = ["Fill", "Hug", "Fixed"] as const;

function CanvasDemo() {
  const [mode, setMode] = useState<(typeof SIZING)[number]>("Hug");
  const width = mode === "Fill" ? "100%" : mode === "Hug" ? "auto" : "132px";
  return (
    <div className="w-full max-w-[240px] space-y-3">
      <div className="rounded-[4px] bg-white p-2 shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
        <div className="flex h-[44px] items-center rounded-[2px] border border-dashed border-[#D4D4D8] p-1.5">
          <span
            className="inline-flex h-full items-center justify-center rounded-[4px] bg-[#18181B] px-3 text-[12px] font-medium text-white transition-[width] duration-300 ease-out"
            style={{ width }}
          >
            Button
          </span>
        </div>
      </div>
      <div role="radiogroup" aria-label="Width" className="grid grid-cols-3 gap-1 rounded-[8px] bg-white p-1 shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
        {SIZING.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => setMode(m)}
            className={cn(
              "h-7 rounded-[4px] text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55",
              mode === m ? "bg-[#18181B] text-white" : "text-[#6C6C76] hover:bg-[#F5F5F4] hover:text-[#18181B]",
            )}
          >
            {m}
          </button>
        ))}
      </div>
    </div>
  );
}

const CODE_SAMPLE = `<a class="btn">Get started</a>

.btn {
  padding: 10px 18px;
  border-radius: 8px;
  background: #18181B;
}`;

function CodeDemo() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="w-full max-w-[240px] overflow-hidden rounded-[8px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
      <div className="flex items-center justify-between border-b border-[#ECECEA] px-3 py-1.5">
        <span className="font-mono text-[11px] text-[#6C6C76]">button.html</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(CODE_SAMPLE).catch(() => {});
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          }}
          className="inline-flex h-6 items-center gap-1 rounded-[4px] px-1.5 text-[11px] font-medium text-[#3F3F46] transition-colors hover:bg-[#F5F5F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55"
        >
          {copied ? <Check className="h-3 w-3" strokeWidth={2} /> : <Copy className="h-3 w-3" strokeWidth={1.75} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[11px] leading-[1.6] text-[#3F3F46]">{CODE_SAMPLE}</pre>
    </div>
  );
}

const STEPS = [
  {
    num: "01",
    title: "References",
    body: "Drop images or a moodboard. Hierarchy, spacing rhythm and palette compile into real constraints.",
    Demo: ReferencesDemo,
  },
  {
    num: "02",
    title: "Canvas",
    body: "Direct manipulation with Fill, Hug and Fixed sizing, a clean layer tree and a precise inspector.",
    Demo: CanvasDemo,
  },
  {
    num: "03",
    title: "Code",
    body: "Export clean HTML and React or publish a live link. Your layout leaves as code you own.",
    Demo: CodeDemo,
  },
] as const;

function Nav() {
  const { openWaitlist } = useWaitlist();

  return (
    <header className="w-full">
      <div className="mx-auto flex h-16 max-w-[1040px] items-center justify-between px-5 md:h-20 md:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55 focus-visible:ring-offset-2 focus-visible:ring-offset-[#F2F2F0]"
          style={{
            fontFamily: '"Noto Serif", Georgia, serif',
            fontWeight: 500,
            letterSpacing: "-0.015em",
            fontSynthesis: "none",
          }}
        >
          <LogoMark />
          <span className="studio-os-wordmark text-[15px] text-[#18181B]">studio OS</span>
        </Link>

        <div className="flex items-center gap-2 sm:gap-3">
          <Link
            href="/auth/login"
            className="rounded-[8px] px-3 py-2 text-[14px] font-medium text-[#52525B] transition-colors hover:bg-white hover:text-[#18181B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55"
          >
            Sign in
          </Link>
          <button
            type="button"
            onClick={openWaitlist}
            className="rounded-[8px] bg-[#18181B] px-4 py-2 text-[14px] font-medium text-white transition-colors hover:bg-[#27272A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55 focus-visible:ring-offset-2 focus-visible:ring-offset-[#F2F2F0]"
          >
            Join waitlist
          </button>
        </div>
      </div>
    </header>
  );
}

/**
 * Interactive Split-Editor canvas preview.
 * Clicking a reference switches the compiled taste tokens and live artboard.
 */
function CanvasPreview() {
  const [selectedId, setSelectedId] = useState<string>(REFERENCE_PRESETS[0].id);
  const [copied, setCopied] = useState(false);

  const active = REFERENCE_PRESETS.find((r) => r.id === selectedId) ?? REFERENCE_PRESETS[0];

  const handleCopy = useCallback(() => {
    void navigator.clipboard?.writeText(active.html).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }, [active.html]);

  return (
    <div aria-label="Interactive Studio OS canvas preview" role="group">
      <div className="grid gap-4 lg:grid-cols-[152px_minmax(0,1fr)_220px] lg:items-center lg:gap-6">
        {/* Reference strip */}
        <div className="flex flex-col gap-2.5">
          <span className="text-[12px] font-medium text-[#6C6C76]">References</span>
          <div className="grid grid-cols-3 gap-2.5 lg:grid-cols-1" role="radiogroup" aria-label="Choose a visual reference">
            {REFERENCE_PRESETS.map((ref) => {
              const isSelected = ref.id === active.id;
              return (
                <button
                  key={ref.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setSelectedId(ref.id)}
                  className={cn(
                    "group flex flex-col overflow-hidden rounded-[10px] bg-white p-1.5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55",
                    isSelected
                      ? "ring-2 ring-[#4B57DB] shadow-[0_2px_10px_rgba(75,87,219,0.14)]"
                      : "border border-[#E5E5E0] hover:border-[#C8C8C2]"
                  )}
                >
                  <div className="aspect-[16/10] w-full overflow-hidden rounded-[6px] border border-[#ECECE8] bg-[#ECECE8]">
                    <ReferenceThumbnail id={ref.id} />
                  </div>
                  <span
                    className={cn(
                      "mt-1.5 px-1 text-[12px] font-medium",
                      isSelected ? "text-[#18181B]" : "text-[#6C6C76]"
                    )}
                  >
                    {ref.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Selected artboard */}
        <div className="min-w-0">
          <div className="mb-2 flex items-center justify-between">
            <span className="inline-flex items-center rounded-[4px] bg-[#4B57DB] px-2 py-0.5 font-mono text-[11px] font-medium text-white">
              Hero
            </span>
            <span className="font-mono text-[11px] text-[#6C6C76]">1440 × auto</span>
          </div>

          <div
            className="rounded-[4px] border-2 border-[#4B57DB] p-5 shadow-[0_1px_2px_rgba(0,0,0,0.05),0_12px_32px_rgba(0,0,0,0.08)] transition-colors duration-200 sm:p-9"
            style={{
              backgroundColor: active.artboardBg,
              color: active.artboardText,
            }}
          >
            <div className="mb-6 flex items-center justify-between sm:mb-8">
              <span className="text-[13px] font-medium tracking-[-0.01em]" style={{ color: active.artboardText }}>
                atelier
              </span>
              <div className="flex items-center gap-4 text-[12px]" style={{ color: active.artboardMuted }}>
                <span>Work</span>
                <span>Studio</span>
              </div>
            </div>

            <div className="max-w-[380px]">
              <p
                className={cn(
                  "text-[26px] leading-[1.12] tracking-[-0.025em] sm:text-[32px]",
                  active.serif ? "font-normal" : "font-sans font-medium"
                )}
                style={{
                  color: active.artboardText,
                  fontFamily: active.serif ? '"Noto Serif", Georgia, serif' : undefined,
                }}
              >
                {active.headline}
              </p>
              <p className="mt-3 text-[14px] leading-[1.55]" style={{ color: active.artboardMuted }}>
                {active.subline}
              </p>
              <div className="mt-6 flex items-center gap-3">
                <span
                  className="inline-flex rounded-[6px] px-4 py-2 text-[13px] font-medium transition-colors duration-200"
                  style={{ backgroundColor: active.accentBg, color: active.accentText }}
                >
                  Get started
                </span>
                <span
                  className="hidden rounded-[6px] border px-3.5 py-2 text-[13px] font-medium sm:inline-flex"
                  style={{ borderColor: active.artboardBorder, color: active.artboardMuted }}
                >
                  Learn more
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Floating Split-Editor panel */}
        <div className="flex flex-col rounded-[16px] bg-white p-2 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_32px_rgba(0,0,0,0.06)]">
          <div className="rounded-[10px] bg-[#F5F5F4] p-3">
            <p className="mb-2.5 text-[12px] font-medium text-[#3F3F46]">Compiled taste</p>
            <dl className="grid grid-cols-3 gap-1.5 text-[12px] lg:block lg:space-y-2">
              <div className="flex flex-col gap-0.5 rounded-[4px] bg-white px-2.5 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] lg:flex-row lg:items-center lg:justify-between">
                <dt className="text-[#6C6C76]">Type</dt>
                <dd className="truncate font-mono text-[#18181B]">{active.typeVoice}</dd>
              </div>
              <div className="flex flex-col gap-0.5 rounded-[4px] bg-white px-2.5 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] lg:flex-row lg:items-center lg:justify-between">
                <dt className="text-[#6C6C76]">Rhythm</dt>
                <dd className="truncate font-mono text-[#18181B]">{active.rhythm}</dd>
              </div>
              <div className="flex flex-col gap-0.5 rounded-[4px] bg-white px-2.5 py-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] lg:flex-row lg:items-center lg:justify-between">
                <dt className="text-[#6C6C76]">Layout</dt>
                <dd className="truncate font-mono text-[#18181B]">{active.sizing}</dd>
              </div>
            </dl>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-[8px] bg-[#18181B] px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#27272A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
                Copied HTML
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                Copy HTML
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function CursorSite() {
  return (
    <WaitlistProvider>
      <CursorSiteContent />
    </WaitlistProvider>
  );
}

function CursorSiteContent() {
  const { openWaitlist } = useWaitlist();

  return (
    <div className="min-h-screen bg-[#F2F2F0] bg-[radial-gradient(rgba(0,0,0,0.045)_1px,transparent_1px)] bg-[length:24px_24px] text-[#18181B] selection:bg-[#4B57DB]/15 selection:text-[#18181B]">
      <Nav />

      <main>
        {/* Hero */}
        <section className="mx-auto max-w-[1040px] px-5 pb-20 pt-10 md:px-8 md:pb-24 md:pt-12">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease }}
            className="max-w-[780px]"
          >
            <h1 className="font-['Noto_Serif'] text-[clamp(2.5rem,5vw,4rem)] font-normal leading-[1.04] tracking-[-0.03em] text-[#18181B]">
              Design with references.
            </h1>
            <p className="mt-4 max-w-[460px] text-[17px] leading-[1.55] text-[#52525B] md:text-[18px]">
              Drop a moodboard. Studio OS turns your visual taste into a live canvas and clean code.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={openWaitlist}
                className="rounded-[8px] bg-[#18181B] px-5 py-2.5 text-[14px] font-medium text-white transition-colors hover:bg-[#27272A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55 focus-visible:ring-offset-2 focus-visible:ring-offset-[#F2F2F0]"
              >
                Join waitlist
              </button>
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease, delay: 0.06 }}
            className="mt-10 md:mt-11"
          >
            <CanvasPreview />
          </motion.div>
        </section>

        <section aria-labelledby="loop-title">
          <div className="mx-auto max-w-[1040px] px-5 py-20 md:px-8 md:py-28">
            <h2 id="loop-title" className="font-['Noto_Serif'] text-[clamp(1.75rem,3vw,2.35rem)] font-normal leading-[1.1] tracking-[-0.025em] text-[#18181B]">
              One loop, three surfaces.
            </h2>
            <ol className="mt-10 grid gap-3 md:grid-cols-3">
              {STEPS.map((step) => (
                <li key={step.num} className="flex flex-col rounded-[16px] bg-white p-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_32px_rgba(0,0,0,0.06)]">
                  <div className="flex h-[196px] items-center justify-center rounded-[10px] bg-[#F5F5F4] p-4">
                    <step.Demo />
                  </div>
                  <div className="px-3 pb-3 pt-4">
                    <p className="font-mono text-[11px] text-[#6C6C76]">{step.num}</p>
                    <h3 className="mt-1 text-[16px] font-medium tracking-[-0.01em] text-[#18181B]">{step.title}</h3>
                    <p className="mt-1.5 text-[14px] leading-[1.55] text-[#52525B]">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="system-title">
          <div className="mx-auto max-w-[1040px] px-5 pb-20 md:px-8 md:pb-28">
            <div className="mb-10 grid gap-5 md:grid-cols-2 md:items-end">
              <h2 id="system-title" className="font-['Noto_Serif'] text-[clamp(1.85rem,3.4vw,2.75rem)] font-normal leading-[1.08] tracking-[-0.025em] text-[#18181B]">
                Keep your eye.
                <br />
                <span className="text-[#6B6B75]">Lose the translation.</span>
              </h2>
              <p className="max-w-[420px] text-[16px] leading-[1.6] text-[#52525B] md:justify-self-end">
                References compile into a system like this one: a type scale, a spacing rhythm, radii and color. Every
                generation is held to it. This page is built from the editor&rsquo;s own.
              </p>
            </div>
            <TasteSpecimens />
          </div>
        </section>

        {/* Closing */}
        <section className="mx-auto max-w-[1040px] px-5 pb-20 md:px-8 md:pb-28">
          <div className="flex flex-col items-start justify-between gap-6 rounded-[16px] bg-white p-8 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_32px_rgba(0,0,0,0.06)] sm:flex-row sm:items-center md:p-10">
            <h2 className="font-['Noto_Serif'] text-[clamp(1.75rem,3vw,2.35rem)] font-normal leading-[1.1] tracking-[-0.025em] text-[#18181B]">
              Start with your references.
            </h2>
            <button
              type="button"
              onClick={openWaitlist}
              className="shrink-0 rounded-[8px] bg-[#18181B] px-5 py-2.5 text-[14px] font-medium text-white transition-colors hover:bg-[#27272A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4B57DB]/55 focus-visible:ring-offset-2 focus-visible:ring-offset-[#F2F2F0]"
            >
              Join waitlist
            </button>
          </div>
        </section>
      </main>

      <footer>
        <div className="mx-auto flex max-w-[1040px] flex-col gap-4 px-5 py-8 sm:flex-row sm:items-center sm:justify-between md:px-8">
          <div className="flex items-center gap-2.5">
            <LogoMark />
            <span className="studio-os-wordmark text-[14px] text-[#18181B]">studio OS</span>
          </div>
          <div className="flex items-center gap-6 text-[13px] text-[#6B6B75]">
            <Link href="/privacy" className="transition-colors hover:text-[#18181B]">
              Privacy
            </Link>
            <span>© 2026 Studio OS</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
