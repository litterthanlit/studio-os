"use client";
// @matter/matte-motion 2027.03.27. What changed: https://matterui.dev/changelog.md

/**
 * Copied: how Matte says that something was copied, as one line all the way (line.ts).
 *
 * - `CopyMark`: the back sheet of the copy mark slides behind the front one, and that sheet opens at its top and lies down
 *   as a check. Green comes as it lands.
 * - `CopyWord`: in "Copy", "Copy link" or any words that start with Copy, the y bends into the i and the line goes on to
 *   write the e and the d. Any other words step back while Copied is written from its first letter. In a button that has
 *   no mark, `centred` brings a green dot beside the word, and its check is drawn as the word lands.
 *
 * Both are drawings of one number from 0 to 1, so a second press half way turns back from where it is. After a key and with
 * reduced motion they change at once. They are only drawings: the button names itself, and its status is said beside it.
 */
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { useMatteMotion } from "./deal";
import { lastInput } from "./index";
import { STEPS, cut, letterOf, lineWidth, pathOf, soft, type Line } from "./line";

/* In ms, all of it, for the mark and the word alike, so they land together. A line needs longer than the 400 of what only
   moves, or nobody sees it bend. */
const COPIED_MS = 680;
/* The server has no layout to read. */
const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;
/** How far along the part from `a` to `b` is when the whole is at `u`. */
const part = (u: number, a: number, b: number) => soft((u - a) / (b - a));
const mix = (a: Line, b: Line, t: number): Line => a.map((v, i) => v + (b[i]! - v) * t);

/** Runs `show` from where it is to 1 when `done`, and back to 0. */
function useWay(done: boolean, show: (u: number) => void) {
  const { reduced } = useMatteMotion();
  const at = useRef(done ? 1 : 0);
  const latest = useRef(show);
  latest.current = show;
  useLayout(() => {
    const from = at.current;
    const to = done ? 1 : 0;
    const go = (u: number) => latest.current((at.current = u));
    if (from === to || reduced || lastInput() === "keyboard") return go(to);
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const gone = Math.max(0, now - start) / COPIED_MS;
      go(to ? Math.min(1, from + gone) : Math.max(0, from - gone));
      if (at.current !== to) frame = requestAnimationFrame(step);
    };
    step(start);
    return () => cancelAnimationFrame(frame);
  }, [done, reduced]);
}

/** Points along straight lines and soft corners, half of the steps from each path, so both halves of a sheet open alike. */
function sheet(...halves: [number, number][][]): Line {
  const line = new Float32Array(STEPS * 2);
  halves.forEach((points, h) => {
    const far = [0];
    for (let k = 1; k < points.length; k++) far.push(far[k - 1]! + Math.hypot(points[k]![0] - points[k - 1]![0], points[k]![1] - points[k - 1]![1]));
    const half = STEPS / 2;
    for (let k = 0, s = 0; k < half; k++) {
      const along = (k / (half - 1)) * far[far.length - 1]!;
      while (s < far.length - 2 && far[s + 1]! < along) s++;
      const u = (along - far[s]!) / (far[s + 1]! - far[s]! || 1);
      for (const n of [0, 1] as const) line[(h * half + k) * 2 + n] = points[s]![n] + (points[s + 1]![n] - points[s]![n]) * u;
    }
  });
  return line;
}
/** A corner of the copy mark: from `a` past `c` to `b`, as eight short lines. */
const corner = (a: [number, number], c: [number, number], b: [number, number]) =>
  Array.from({ length: 9 }, (_, k): [number, number] => {
    const t = k / 8;
    const u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
  });
/* On the icons' grid of 24. The front sheet goes from the middle of its top round both ways to the middle of its bottom, so
   it opens at the top and its bottom becomes the foot of the check. */
const FRONT = sheet([[15, 9], ...corner([10.6, 9], [9, 9], [9, 10.6]), ...corner([9, 19.4], [9, 21], [10.6, 21]), [15, 21]], [[15, 21], ...corner([19.4, 21], [21, 21], [21, 19.4]), ...corner([21, 10.6], [21, 9], [19.4, 9]), [15, 9]]);
const CHECK = sheet([[4.5, 12.6], [9.7, 17.8]], [[9.7, 17.8], [19.6, 6.6]]);
const back = (t: number) => {
  const near = 3.5 + 5.5 * t;
  const far = near + 12;
  return `M${near} ${far}L${near} ${near + 1.6}Q${near} ${near} ${near + 1.6} ${near}L${far} ${near}`;
};

/** The copy mark, which becomes a green check while `done`. */
export function CopyMark({ done, size = 16 }: { done: boolean; size?: number }) {
  const mark = useRef<SVGSVGElement>(null);
  const behind = useRef<SVGPathElement>(null);
  const front = useRef<SVGPathElement>(null);
  useWay(done, (u) => {
    const gone = part(u, 0, 0.42);
    behind.current!.setAttribute("d", gone < 0.999 ? back(gone) : "");
    front.current!.setAttribute("d", pathOf([mix(FRONT, CHECK, part(u, 0.3, 1))]));
    mark.current!.style.stroke = `color-mix(in oklab, var(--matter-status-success-mark) ${Math.round(part(u, 0.62, 1) * 100)}%, currentColor)`;
  });
  return (
    <svg ref={mark} data-depth-glyph="" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className="shrink-0">
      <path ref={behind} d={done ? "" : back(0)} />
      <path ref={front} d={pathOf([done ? CHECK : FRONT])} />
    </svg>
  );
}

const SAID = "Copied";
const KEPT = "Cop";

/* The dot beside the word, and the room it takes with its gap, in px. */
const DOT = 16;
const DOT_ROOM = DOT + 6;
/* The check in StatusIcon's disc, and how long it is, a little over. */
const DOT_CHECK = "M7.9 12.4 10.9 15.4 16.3 9";
const DOT_CHECK_LENGTH = 13;

/**
 * Words that become Copied while `done`. They and Copied share one cell, so the button keeps its width. `centred` is for a
 * button that has no mark: a green dot with a check comes beside the word, and the two stand in the middle.
 */
export function CopyWord({ done, children, centred = false, className = "" }: { done: boolean; children: string; centred?: boolean; className?: string }) {
  const stays = children.startsWith("Copy") ? KEPT : "";
  const before = children.slice(stays.length);
  const after = SAID.slice(stays.length);
  const root = useRef<HTMLSpanElement>(null);
  const first = useRef<HTMLSpanElement>(null);
  const old = useRef<HTMLSpanElement>(null);
  const next = useRef<HTMLSpanElement>(null);
  const pen = useRef<SVGPathElement>(null);
  const dot = useRef<SVGCircleElement>(null);
  const check = useRef<SVGPathElement>(null);
  const mask = useId().replace(/[^\w-]/g, "");
  /* Where each letter of the new word stands, in ems, read when it starts. */
  const lines = useRef<Line[][]>([]);
  useWay(done, (u) => {
    const still = u <= 0 || u >= 1;
    if (!still && !pen.current!.getAttribute("d")) {
      const css = getComputedStyle(next.current!);
      const em = parseFloat(css.fontSize) || 1;
      const text = next.current!.firstChild!;
      const range = document.createRange();
      const zero = next.current!.getBoundingClientRect().left;
      lines.current = [...after].map((ch, i) => {
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        return letterOf(ch, (range.getBoundingClientRect().left - zero) / em);
      });
      pen.current!.setAttribute("stroke-width", String(lineWidth(Number(css.fontWeight) || 400)));
    }
    const drawn: Line[] = [];
    if (!still) {
      const from = stays ? letterOf("y") : [];
      lines.current.forEach((letter, k) => {
        /* The y bends into the i. Every other letter is written, each a little after the one before. */
        if (stays && k === 0) return letter.forEach((line, n) => drawn.push(mix(from[n]!, line, part(u, 0.08, 0.55))));
        const starts = stays ? 0.1 + 0.2 * k : 0.12 + 0.11 * k;
        const takes = stays ? 0.48 : 0.33;
        letter.forEach((line) => drawn.push(cut(line, 0, part(u, starts, starts + takes))));
      });
    }
    pen.current!.setAttribute("d", pathOf(drawn));
    first.current!.style.opacity = u <= 0 ? "1" : "0";
    old.current!.style.opacity = String(1 - part(u, 0, 0.35));
    next.current!.style.opacity = String(Math.max(0, (u - 0.94) / 0.06));
    if (!centred) return;
    root.current!.style.transform = u <= 0 ? "" : `translateX(${((old.current!.parentElement!.offsetWidth - next.current!.offsetWidth + DOT_ROOM) / 2) * part(u, 0, 0.7)}px)`;
    dot.current!.setAttribute("r", String(10.1 * part(u, 0.35, 0.8)));
    check.current!.setAttribute("stroke-dashoffset", String(DOT_CHECK_LENGTH * (1 - part(u, 0.6, 1))));
  });
  return (
    <span ref={root} className={"relative inline-flex max-w-full items-baseline " + className}>
      {/* The word is drawn in pieces, and pieces would be read as "Cop y", so it is read from here, whole. */}
      {stays && <span className="sr-only">{children}</span>}
      {/* It stands outside the words, so it takes no room from them. A little of the words' own color goes into the green, so
          it is seen on the ink key and on the light one alike. */}
      {centred && (
        <svg viewBox="0 0 24 24" width={DOT} height={DOT} fill="none" aria-hidden="true" focusable="false" className="pointer-events-none absolute end-full top-1/2 me-1.5 -translate-y-1/2 text-[color-mix(in_oklab,var(--matter-status-success-mark),currentColor_30%)]">
          <mask id={mask} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
            <rect width="24" height="24" fill="white" /* mask luminance, white keeps */ />
            <path ref={check} d={DOT_CHECK} stroke="black" /* mask luminance, black cuts */ strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={`${DOT_CHECK_LENGTH} 99`} strokeDashoffset={done ? 0 : DOT_CHECK_LENGTH} />
          </mask>
          <circle ref={dot} cx="12" cy="12" r={done ? 10.1 : 0} fill="currentColor" mask={`url(#${mask})`} />
        </svg>
      )}
      <span aria-hidden={stays ? true : undefined}>{stays}</span>
      <span aria-hidden={stays ? true : undefined} className={"inline-grid min-w-0 " + (stays ? "justify-items-start whitespace-pre" : "justify-items-[inherit]")}>
        <span className="col-start-1 row-start-1 min-w-0">
          {/* The y is the line itself, so it goes the moment the line starts. What comes after it steps back. */}
          <span ref={first} style={{ opacity: done ? 0 : 1 }}>{stays ? before.slice(0, 1) : ""}</span>
          <span ref={old} style={{ opacity: done ? 0 : 1 }}>{stays ? before.slice(1) : before}</span>
        </span>
        <span aria-hidden="true" className="col-start-1 row-start-1 whitespace-pre select-none">
          {/* The pen: nothing wide and nothing tall, so it stands on the baseline where the word starts, and one unit of it is
              one em. */}
          <span className="pointer-events-none relative inline-block size-0">
            <svg viewBox="0 -1 1 1" fill="none" className="absolute bottom-0 left-0 size-[1em] max-w-none overflow-visible">
              <path ref={pen} stroke="currentColor" strokeLinejoin="round" />
            </svg>
          </span>
          <span ref={next} style={{ opacity: done ? 1 : 0 }}>{after}</span>
        </span>
      </span>
    </span>
  );
}
