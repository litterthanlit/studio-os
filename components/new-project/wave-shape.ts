/** The import wave: a ribbon of strings, held at both ends, turning about its length. */
export const WAVE_WIDTH = 440;
export const WAVE_HEIGHT = 142;
export const WAVE_STRINGS = 32;

const MID = WAVE_HEIGHT / 2;
const REACH = 62;
const SEGMENTS = 12;
const STEP = 1 / SEGMENTS;
const NUDGE = 1e-3;

/** What the project path decides, so each project keeps its own wave. */
export type WaveCharacter = { node: number; turns: number; sway: number };

export type WavePose = {
  /** How far the ribbon has turned, in radians. */
  turn: number;
  /** 0 is a flat line, 1 is fully open. */
  open: number;
  /** A ripple crossing the ribbon: its centre along the length (0 to 1) and its strength. */
  ripple: { at: number; strength: number } | null;
};

export const REST: WavePose = { turn: 0, open: 1, ripple: null };

export function waveCharacter(identity: string): WaveCharacter {
  let seed = 0;
  for (const char of identity) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  return {
    node: 0.44 + (seed % 35) / 290,
    turns: 1.15 + ((seed >>> 8) % 70) / 230,
    sway: ((seed >>> 16) % 628) / 100,
  };
}

const smooth = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * c * (c * (6 * c - 15) + 10);
};

function height(u: number, t: number, { node, turns, sway }: WaveCharacter, { turn, open, ripple }: WavePose): number {
  const held = smooth(u / 0.42) * smooth((1 - u) / 0.5);
  const angle = -Math.PI / 2 + Math.PI * turns * (u - node) + turn;
  const across = (1 - 2 * t) * Math.cos(angle);
  const fold = 0.3 * Math.sin(Math.PI * t) * Math.sin(angle);
  const drift = 0.1 * Math.sin(2 * Math.PI * u + sway + turn);
  let y = (across + fold + drift) * open;
  if (ripple) {
    const near = (u - ripple.at) / 0.13;
    y += ripple.strength * Math.exp(-near * near) * Math.cos(near * 3.2 - t * 1.4);
  }
  return MID + REACH * held * y;
}

/** One smooth SVG path. Neighbouring curves share a slope, so the string never kinks. */
export function wavePath(index: number, character: WaveCharacter, pose: WavePose): string {
  const t = index / (WAVE_STRINGS - 1);
  const at = (u: number) => height(u, t, character, pose);
  const slope = (u: number) => (at(Math.min(1, u + NUDGE)) - at(Math.max(0, u - NUDGE))) / (2 * NUDGE);
  const dx = (WAVE_WIDTH * STEP) / 3;
  let y = at(0);
  let m = slope(0);
  let d = `M0 ${y.toFixed(2)}`;
  for (let s = 1; s <= SEGMENTS; s++) {
    const u = s * STEP;
    const x = u * WAVE_WIDTH;
    const nextY = at(u);
    const nextM = slope(u);
    d += `C${(x - 2 * dx).toFixed(1)} ${(y + (m * STEP) / 3).toFixed(2)} ${(x - dx).toFixed(1)} ${(nextY - (nextM * STEP) / 3).toFixed(2)} ${x.toFixed(1)} ${nextY.toFixed(2)}`;
    y = nextY;
    m = nextM;
  }
  return d;
}
