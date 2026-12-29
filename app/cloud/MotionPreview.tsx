"use client";

import { Pause, Play, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CloudFrame } from "@/lib/cloud/types";

type Samples = NonNullable<CloudFrame["motion"]>;

// Separate playback from the editable still. Scrubbing must never change a
// selection, consume a sandbox run, or imply that a moving scene was verified.
export function MotionPreview({ samples }: { samples: Samples }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const next = (index + 1) % samples.length;
    const delay = next ? samples[next].ms - samples[index].ms : 160;
    const timer = setTimeout(() => setIndex(next), Math.max(50, delay));
    return () => clearTimeout(timer);
  }, [samples, index, playing]);
  const current = samples[index];
  return <>
    <button aria-label="Preview motion" title="Preview motion" onClick={() => {
      setIndex(0);
      dialog.current?.showModal();
      setPlaying(true);
    }}><Play size={15} /></button>
    <dialog ref={dialog} className="ce-motion ce-panel" aria-label="Motion preview" onClose={() => setPlaying(false)}>
      <div className="ce-row">
        <span>Motion sample · {samples.length} frames</span>
        <button aria-label="Close motion preview" onClick={() => dialog.current?.close()}><X size={15} /></button>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- Private in-memory sample from the isolated browser. */}
      <img alt="Motion sample" src={current.image} draggable={false} />
      <div className="ce-row">
        <button aria-label={playing ? "Pause sample" : "Play sample"} onClick={() => setPlaying(!playing)}>
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <input aria-label="Sample frame" type="range" min={0} max={samples.length - 1} value={index}
          onChange={event => { setPlaying(false); setIndex(Number(event.currentTarget.value)); }} />
        <span>{(current.ms / 1000).toFixed(2)} s</span>
      </div>
    </dialog>
  </>;
}
