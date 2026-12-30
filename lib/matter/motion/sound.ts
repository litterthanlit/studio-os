import { createContext, createElement, useContext, type ReactNode } from "react";

export type VoiceName = "key-down" | "key-up" | "switch" | "notch" | "digit";
export type PlayOptions = { pitch?: number; gain?: number };

const Muted = createContext(false);

export function SoundProvider({ muted = false, children }: { muted?: boolean; children: ReactNode }) {
  return createElement(Muted.Provider, { value: muted }, children);
}

const play: (name: VoiceName, options?: PlayOptions) => void = () => {};

export function useSound() {
  return { play, on: false, muted: useContext(Muted) };
}
