"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import pictures from "./pictures.json";

const IDEAS = {
  a: { name: "Water line", kept: "A · Water line, with Water 61%." },
  b: { name: "The day as a curve", kept: "B · The day as a curve." },
  c: { name: "Next tide first", kept: "C · Next tide first." },
} as const;
type IdeaId = keyof typeof IDEAS;
const IDS = Object.keys(IDEAS) as IdeaId[];

type Box = { x: number; y: number; width: number; height: number };

/** A real button over the one in the picture. Small ones reach past what is drawn, so a thumb can hit them. */
function Spot({ at, of, label, pressed, onClick }: { at: Box; of: { width: number; height: number }; label: string; pressed?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className="absolute cursor-pointer rounded-panel outline-offset-2 before:absolute before:-inset-1 focus-visible:outline-2 focus-visible:outline-accent"
      style={{
        left: `${(at.x / of.width) * 100}%`,
        top: `${(at.y / of.height) * 100}%`,
        width: `${(at.width / of.width) * 100}%`,
        height: `${(at.height / of.height) * 100}%`,
      }}
    />
  );
}

/** The first screen: the words, a running app with Studio's ideas in it, and what the agent hears. */
export function IdeaDemo({ children }: { children: ReactNode }) {
  const [idea, setIdea] = useState<IdeaId>("a");
  const [kept, setKept] = useState(false);
  // The other pictures wait until someone reaches for the demo.
  const [near, setNear] = useState(false);
  const { wide, phone } = pictures.ideas;
  const spots = wide.spots[idea];
  const shown = `${kept ? "kept" : "idea"}-${idea}`;
  const lost = IDS.filter((id) => id !== idea).map((id) => IDEAS[id].name);

  return (
    <div className="grid lg:min-h-[min(100svh,980px)] lg:grid-cols-[minmax(400px,35%)_minmax(0,1fr)] lg:grid-rows-[1fr_auto]">
      <div className="min-w-0 bg-shell-surface">{children}</div>

      <div className="flex items-center bg-[#F3F4F1] lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:px-5">
        <div
          role="group"
          aria-label="Try it: three ideas in a running app"
          onPointerEnter={() => setNear(true)}
          onFocus={() => setNear(true)}
          className="relative mx-auto aspect-[390/700] w-full max-w-[1120px] sm:aspect-[1040/800]"
        >
          {IDS.flatMap((id) => [`idea-${id}`, `kept-${id}`]).map((picture) => {
            const first = picture === "idea-a";
            if (!first && !near && picture !== shown) return null;
            return (
              <picture key={picture}>
                <source media="(max-width: 639px)" srcSet={`/landing/phone-${picture.startsWith("kept") ? "kept" : "idea"}-a.webp`} />
                <img
                  src={`/landing/${picture}.webp`}
                  width={wide.width}
                  height={wide.height}
                  fetchPriority={first ? "high" : "auto"}
                  alt={
                    picture === shown
                      ? `A tide times app called Low Water, showing the idea “${IDEAS[idea].name}”. ${kept ? "Studio says it is kept." : "Studio’s panel below offers three ideas."}`
                      : ""
                  }
                  // The first picture stays underneath, so nothing flashes while another one loads.
                  className={cn("absolute inset-0 h-full w-full transition-opacity duration-(--duration-base) ease-out", picture === shown || first ? "opacity-100" : "opacity-0", picture === shown && "z-1")}
                />
              </picture>
            );
          })}
          <div className="absolute inset-0 z-2 hidden sm:block">
            {kept ? (
              <Spot at={spots.undo} of={wide} label="Undo" onClick={() => setKept(false)} />
            ) : (
              <>
                {IDS.map((id) => (
                  <Spot key={id} at={spots[id]} of={wide} label={`Show idea ${id.toUpperCase()}, ${IDEAS[id].name}`} pressed={idea === id} onClick={() => setIdea(id)} />
                ))}
                <Spot at={spots.keep} of={wide} label={`Keep idea ${idea.toUpperCase()}`} onClick={() => setKept(true)} />
              </>
            )}
          </div>
          <div className="absolute inset-0 z-2 sm:hidden">
            {kept ? (
              <Spot at={phone.spots.a.undo} of={phone} label="Undo" onClick={() => setKept(false)} />
            ) : (
              <Spot at={phone.spots.a.keep} of={phone} label="Keep idea A" onClick={() => { setIdea("a"); setKept(true); }} />
            )}
          </div>
        </div>
      </div>

      <div className="bg-shell-surface p-5 lg:px-12 lg:pb-12 lg:pt-0">
        <section aria-labelledby="agent-hears" className="min-h-[214px] rounded-card bg-[#18181B] px-5 pb-5 pt-4 text-[#E4E4E7]">
          <h2 id="agent-hears" className="mb-3 text-[13px] font-medium text-[#A1A1AA]">
            What your agent hears
          </h2>
          <div aria-live="polite" className="space-y-2.5 font-mono text-[12.5px] leading-[1.65] [&_p]:font-mono [&_p]:text-[#E4E4E7]">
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
