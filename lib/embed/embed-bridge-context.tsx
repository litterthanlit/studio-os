"use client";

import * as React from "react";
import type { EmbedOptionPick } from "./embed-bridge";

/** Return the ID of the local confirmation to include in the reducer action. */
export type LocalEmbedOptionPickHandler = (pick: EmbedOptionPick) => string | undefined;

export const EmbedLocalOptionPickContext =
  React.createContext<LocalEmbedOptionPickHandler | null>(null);

export function useQueueEmbedOptionPick(): LocalEmbedOptionPickHandler | null {
  return React.useContext(EmbedLocalOptionPickContext);
}

export const FailedEmbedPicksContext = React.createContext<readonly EmbedOptionPick[]>([]);

export function useFailedEmbedPick(directionId: string | undefined) {
  return React.useContext(FailedEmbedPicksContext).find((pick) => pick.directionId === directionId);
}
