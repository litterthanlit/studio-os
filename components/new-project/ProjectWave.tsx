"use client";

import * as React from "react";
import { REST, WAVE_HEIGHT, WAVE_STRINGS, WAVE_WIDTH, waveCharacter, wavePath, type WavePose } from "./wave-shape";

const TURN_SPEED = 0.62; // radians a second: one full turn in about ten seconds
const RIPPLE_SECONDS = 1.3;

/**
 * The project's own wave: its path sets the shape. It carries no claim about the project's contents.
 * While `playing` it opens from a flat line and keeps turning, then slows to a stop where it is.
 * Each rise in `progress` sends one ripple across. It holds still under prefers-reduced-motion.
 */
export function ProjectWave({ identity, playing = false, progress = 0 }: { identity: string; playing?: boolean; progress?: number }) {
  const svg = React.useRef<SVGSVGElement>(null);
  const motion = React.useRef({ turn: 0, turnSpeed: TURN_SPEED, open: 0, openSpeed: 0, ripple: 1 });
  const lastProgress = React.useRef(progress);
  const character = React.useMemo(() => waveCharacter(identity), [identity]);
  const still = React.useMemo(
    () => Array.from({ length: WAVE_STRINGS }, (_, i) => wavePath(i, character, REST)),
    [character],
  );

  React.useEffect(() => {
    if (progress > lastProgress.current) motion.current.ripple = 0;
    lastProgress.current = progress;
  }, [progress]);

  React.useLayoutEffect(() => {
    const m = motion.current;
    if (!svg.current || (!playing && m.open === 0)) return;
    const strings = [...svg.current.querySelectorAll("path")];
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    const draw = (pose: WavePose) => strings.forEach((string, i) => string.setAttribute("d", wavePath(i, character, pose)));
    const drawMotion = () => draw({
      turn: m.turn,
      open: m.open,
      ripple: m.ripple < 1 ? { at: m.ripple * 1.3 - 0.15, strength: 0.34 * Math.sin(Math.PI * m.ripple) } : null,
    });

    let frame = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      const dt = last === null ? 0 : Math.min(0.05, (now - last) / 1000);
      last = now;
      m.openSpeed += (38 * (1 - m.open) - 9 * m.openSpeed) * dt;
      m.open += m.openSpeed * dt;
      m.turnSpeed += ((playing ? TURN_SPEED : 0) - m.turnSpeed) * 2.5 * dt;
      m.turn += m.turnSpeed * dt;
      m.ripple = Math.min(1, m.ripple + dt / RIPPLE_SECONDS);
      drawMotion();
      const settled = !playing && m.turnSpeed < 0.002 && m.ripple === 1;
      if (!settled) frame = requestAnimationFrame(tick);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      if (calm.matches) return draw(REST);
      last = null;
      drawMotion();
      frame = requestAnimationFrame(tick);
    };

    start();
    calm.addEventListener("change", start);
    return () => {
      cancelAnimationFrame(frame);
      calm.removeEventListener("change", start);
    };
  }, [playing, character]);

  return (
    <svg ref={svg} aria-hidden="true" viewBox={`0 0 ${WAVE_WIDTH} ${WAVE_HEIGHT}`} fill="none" className="block w-full overflow-visible text-accent-text">
      {still.map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth=".85" opacity={0.28 + (i / (WAVE_STRINGS - 1)) * 0.6} />
      ))}
    </svg>
  );
}
