"use client";

import * as React from "react";

export type LocalEmbedOptionPick = {
  directionId: string;
  optionId: string;
  label?: string;
  title?: string;
};

export type LocalEmbedOptionPickHandler = (pick: LocalEmbedOptionPick) => void;

export const EmbedLocalOptionPickContext =
  React.createContext<LocalEmbedOptionPickHandler | null>(null);

export function useNotifyEmbedOptionPicked(): LocalEmbedOptionPickHandler | null {
  return React.useContext(EmbedLocalOptionPickContext);
}
