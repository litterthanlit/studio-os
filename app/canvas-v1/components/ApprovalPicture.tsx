"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import type { Area } from "@/lib/verify/picture-difference";

/** Shows the original bytes from this device. Private captures never reach the image optimizer. */
export function PngImage({ png, onLoad, ...props }: { png: ArrayBuffer; alt: string } & Omit<React.ComponentProps<"img">, "ref" | "src">) {
  const ref = React.useRef<HTMLImageElement>(null);
  const [failed, setFailed] = React.useState<ArrayBuffer>();
  React.useEffect(() => {
    const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
    ref.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [png]);
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
      <img {...props} ref={ref} onLoad={onLoad} onError={() => setFailed(png)} />
      {failed === png && <span role="alert" className="absolute inset-0 grid place-items-center p-4 text-[13px]">This picture could not be displayed. Choose another PNG.</span>}
    </>
  );
}

/** Longer than this is a hold, which peeks. A shorter press switches and stays, so nobody has to hold. */
const HOLD_MS = 300;

export type Stage = { width: number; height: number; actualSize: boolean };

/** Leaves room for the title, the question and its buttons. A view with more to show sets its own room. */
const pictureHeight = "max(24dvh, 92dvh - var(--picture-room, 248px))";
export function stageStyle({ width, height, actualSize }: Stage): React.CSSProperties {
  return actualSize
    ? { width, aspectRatio: `${width} / ${height}` }
    : { width: `min(100%, calc(${pictureHeight} * ${width / height}))`, aspectRatio: `${width} / ${height}` };
}

const frame = "relative mx-auto block shrink-0 overflow-visible rounded-[4px] bg-[var(--ed-group)] shadow-[0_0_0_1px_var(--ed-chip-border)]";

/** Scrolls at actual size. The padding leaves room for the marks, which sit just outside the areas they point at. */
export function PictureArea({ children }: { children: React.ReactNode }) {
  return <div className="-m-2 overflow-auto p-2" style={{ maxHeight: `calc(${pictureHeight} + 16px)` }}>{children}</div>;
}

export function OnePicture({ png, alt, stage, onReady }: { png: ArrayBuffer; alt: string; stage: Stage; onReady?: () => void }) {
  return (
    <div className={frame} style={stageStyle(stage)}>
      <PngImage png={png} alt={alt} onLoad={onReady} className="absolute inset-0 size-full rounded-[4px]" />
    </div>
  );
}

/** One picture of the built screen. Press to see the approved one in the same place. */
export function ComparePicture({ target, built, areas, stage, onReady }: {
  target: ArrayBuffer; built: ArrayBuffer; areas: Area[]; stage: Stage; onReady: () => void;
}) {
  const loaded = React.useRef(new Set<ArrayBuffer>());
  const pressedAt = React.useRef(0);
  const [held, setHeld] = React.useState(false);
  const [switched, setSwitched] = React.useState(false);
  const showsPick = held || switched;
  const load = (png: ArrayBuffer) => {
    loaded.current.add(png);
    if (loaded.current.has(target) && loaded.current.has(built)) onReady();
  };
  const release = () => setHeld(false);

  return (
    <>
      <PictureArea>
        <button
          type="button"
          aria-pressed={showsPick}
          aria-label="Show your pick instead of the built screen"
          className={cn(frame, "cursor-pointer touch-manipulation select-none [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--ed-focus-ring)]")}
          style={stageStyle(stage)}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            pressedAt.current = e.timeStamp;
            setHeld(true);
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onPointerLeave={release}
          onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => {
            const held = e.detail > 0 && e.timeStamp - pressedAt.current >= HOLD_MS;
            setSwitched((on) => !on && !held);
          }}
        >
          <PngImage png={built} alt="" data-picture="built" onLoad={() => load(built)} draggable={false} className="absolute inset-0 size-full rounded-[4px]" />
          <PngImage png={target} alt="" data-picture="pick" onLoad={() => load(target)} draggable={false}
            className={cn("absolute inset-0 size-full rounded-[4px] transition-opacity duration-[var(--duration-fast)] motion-reduce:transition-none", !showsPick && "opacity-0")} />
          {areas.map((area) => (
            <span key={`${area.x},${area.y}`} aria-hidden="true" data-difference="true"
              className="pointer-events-none absolute -m-1.5 box-content rounded-[8px] border-2 border-[var(--accent)] p-1 shadow-[0_0_0_1px_#fff,inset_0_0_0_1px_#fff]"
              style={{
                left: `${(area.x / stage.width) * 100}%`, top: `${(area.y / stage.height) * 100}%`,
                width: `${(area.width / stage.width) * 100}%`, height: `${(area.height / stage.height) * 100}%`,
              }} />
          ))}
        </button>
      </PictureArea>
      {/* Under the picture, where it cannot cover a difference. */}
      <p aria-hidden="true" className="mt-2 text-center text-xs text-[var(--ed-text-muted)]">
        {showsPick ? "Your pick" : "Built. Hold the picture to see your pick."}
      </p>
    </>
  );
}
