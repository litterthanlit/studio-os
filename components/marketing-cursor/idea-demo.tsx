"use client";

import { useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import pictures from "./pictures.json";

const IDEAS = {
  a: { name: "Water line", kept: "A · Water line, with Water 61%." },
  b: { name: "The day as a curve", kept: "B · The day as a curve." },
  c: { name: "Next tide first", kept: "C · Next tide first." },
} as const;
type IdeaId = keyof typeof IDEAS;
const IDS = Object.keys(IDEAS) as IdeaId[];
const pictureOf = (idea: IdeaId, kept: boolean) => `${kept ? "kept" : "idea"}-${idea}`;

type Box = { x: number; y: number; width: number; height: number };
const { wide, phone } = pictures.ideas;

const place = (at: Box, of: { width: number; height: number }) => [
  `${(at.x / of.width) * 100}%`,
  `${(at.y / of.height) * 100}%`,
  `${(at.width / of.width) * 100}%`,
  `${(at.height / of.height) * 100}%`,
];

/** A real button over the one in the picture. A small one reaches past what is drawn, so a thumb can hit it. */
function Spot({ idea, on, label, pressed, onClick }: { idea: IdeaId; on: IdeaId | "keep" | "undo"; label: string; pressed?: boolean; onClick: () => void }) {
  const [x, y, w, h] = place(phone.spots[idea][on], phone);
  const [wideX, wideY, wideW, wideH] = place(wide.spots[idea][on], wide);
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "absolute left-(--x) top-(--y) h-(--h) w-(--w) cursor-pointer touch-manipulation rounded-panel outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent",
        "sm:left-(--wide-x) sm:top-(--wide-y) sm:h-(--wide-h) sm:w-(--wide-w)",
        "before:absolute before:left-1/2 before:top-1/2 before:size-full before:min-h-11 before:min-w-11 before:-translate-1/2",
      )}
      style={{ "--x": x, "--y": y, "--w": w, "--h": h, "--wide-x": wideX, "--wide-y": wideY, "--wide-w": wideW, "--wide-h": wideH } as CSSProperties}
    />
  );
}

const unchanging = () => () => {};

/** The first screen: the words, a running app with Studio's ideas in it, and what the agent hears. */
export function IdeaDemo({ children }: { children: ReactNode }) {
  const [idea, setIdea] = useState<IdeaId>("a");
  const [kept, setKept] = useState(false);
  // The other pictures wait until someone reaches for the demo. A finger gives no warning, so on a touch screen they load straight away.
  const [reached, setReached] = useState(false);
  const touch = useSyncExternalStore(unchanging, () => window.matchMedia("(hover: none)").matches, () => false);
  const near = reached || touch;
  // The picture someone was just looking at stays underneath, and the first one under that, so nothing flashes while the next one loads.
  const [before, setBefore] = useState("idea-a");
  const shown = pictureOf(idea, kept);
  const show = (next: IdeaId, keep: boolean) => {
    if (pictureOf(next, keep) === shown) return;
    setBefore(shown);
    setIdea(next);
    setKept(keep);
  };
  const lost = IDS.filter((id) => id !== idea).map((id) => IDEAS[id].name);

  return (
    <div className="grid lg:min-h-[min(100svh,980px)] lg:grid-cols-[minmax(400px,35%)_minmax(0,1fr)] lg:grid-rows-[1fr_auto]">
      <div className="min-w-0 bg-shell-surface">{children}</div>

      <div className="flex flex-col justify-center bg-[#F3F4F1] pb-5 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:px-5">
        <div
          role="group"
          aria-label="Try a sample: three ideas in a running app"
          onPointerEnter={() => setReached(true)}
          onFocus={() => setReached(true)}
          className="relative mx-auto aspect-[390/700] w-full max-w-[1120px] sm:aspect-[1040/800]"
        >
          {IDS.flatMap((id) => [pictureOf(id, false), pictureOf(id, true)]).map((picture) => {
            const first = picture === "idea-a";
            if (!first && !near && picture !== shown && picture !== before) return null;
            return (
              <picture key={picture}>
                <source media="(max-width: 639px)" srcSet={`/landing/phone-${picture}.webp`} />
                <img
                  src={`/landing/${picture}.webp`}
                  width={wide.width}
                  height={wide.height}
                  fetchPriority={first ? "high" : picture === shown ? "auto" : "low"}
                  alt={
                    picture === shown
                      ? `A tide times app called Low Water, showing the idea “${IDEAS[idea].name}”. ${kept ? "Studio says it is kept." : "Studio’s panel below offers three ideas."}`
                      : ""
                  }
                  className={cn("absolute inset-0 h-full w-full object-cover object-top transition-opacity duration-(--duration-base) ease-out", picture === shown || picture === before || first ? "opacity-100" : "opacity-0", picture === shown && "z-1")}
                />
              </picture>
            );
          })}
          <div className="absolute inset-0 z-2">
            {!kept && IDS.map((id) => (
              <Spot key={id} idea={idea} on={id} label={`Show idea ${id.toUpperCase()}, ${IDEAS[id].name}`} pressed={idea === id} onClick={() => show(id, false)} />
            ))}
            {/* One button, so the keyboard stays on it when Keep turns into Undo. */}
            <Spot idea={idea} on={kept ? "undo" : "keep"} label={kept ? "Undo" : `Keep idea ${idea.toUpperCase()}`} onClick={() => show(idea, !kept)} />
          </div>
        </div>
        <p className="px-5 pt-3 text-center text-[13px] text-[#5A6663]">Try a sample. Pick an idea in the picture, then keep it.</p>
      </div>

      <div className="bg-shell-surface p-5 lg:px-12 lg:pb-12 lg:pt-0">
        <section aria-labelledby="agent-hears" className="min-h-[214px] rounded-card bg-[#18181B] px-5 pb-5 pt-4 text-[#E4E4E7]">
          <h2 id="agent-hears" className="mb-3 text-[13px] font-medium text-[#A1A1AA]">
            What your agent hears
          </h2>
          <div aria-live="polite" className="space-y-2.5 text-[12.5px] leading-[1.65] [&_p]:text-[#E4E4E7]">
            {kept ? (
              <>
                <p>
                  <span className="text-[#ACB5FF]">The builder kept {IDEAS[idea].kept}</span> It is in the app now: src/app.css, src/tide-card.jsx.
                </p>
                <p>Not chosen: {lost.join(", ")}.</p>
              </>
            ) : (
              <>
                <p>
                  The builder pointed at “Tides today” and asked:
                  <br />
                  <span className="text-[#ACB5FF]">I want to feel how high the sea is, not read a table</span>
                </p>
                <p>
                  It is TideCard, in src/tide-card.jsx.
                  <br />
                  Make three ideas that take different approaches.
                </p>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
