"use client";

/**
 * Subscription-based view of the canvas state, for components that must not re-render on
 * every reducer update: the React.memo canvas items and the V6 renderer's hooks.
 *
 * `useCanvas()` (canvas-context.tsx) hands out the whole state, so every consumer re-renders on
 * each SET_VIEWPORT, MOVE_ITEM and selection change. The store context value here never
 * changes; a component reads slices with `useCanvasSelector` and re-renders only when one of
 * its slices changes. `CanvasProvider` mounts `CanvasStoreProvider` with the same state and
 * dispatch it puts on `CanvasContext`.
 */

import React, { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { CanvasAction } from "./canvas-reducer";
import type { UnifiedCanvasState } from "./unified-canvas-state";

type CanvasStore = {
  getState: () => UnifiedCanvasState;
  subscribe: (listener: () => void) => () => void;
  dispatch: React.Dispatch<CanvasAction>;
};

type CanvasStoreHandle = {
  store: CanvasStore;
  /** Record the state the provider is rendering, so children rendered in the same pass read it. */
  setState: (state: UnifiedCanvasState) => void;
  /** Tell subscribers the state changed. No-op when it has not changed since the last call. */
  notify: () => void;
};

function createCanvasStore(
  initialState: UnifiedCanvasState,
  dispatch: React.Dispatch<CanvasAction>,
): CanvasStoreHandle {
  let current = initialState;
  let notified = initialState;
  const listeners = new Set<() => void>();
  return {
    store: {
      getState: () => current,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      dispatch,
    },
    setState: (state) => {
      current = state;
    },
    notify: () => {
      if (notified === current) return;
      notified = current;
      listeners.forEach((listener) => listener());
    },
  };
}

const CanvasStoreContext = createContext<CanvasStore | null>(null);

/**
 * `dispatch` must be stable for the provider's lifetime (the store keeps the first one).
 */
export function CanvasStoreProvider({
  state,
  dispatch,
  children,
}: {
  state: UnifiedCanvasState;
  dispatch: React.Dispatch<CanvasAction>;
  children?: React.ReactNode;
}) {
  const [handle] = useState(() => createCanvasStore(state, dispatch));
  // Latest-value write during render: memoized children that do render in this pass (their
  // props changed) read the same state as `useCanvas()` consumers. The layout effect then wakes
  // the subscribers React skipped, before paint.
  handle.setState(state);
  useLayoutEffect(() => {
    handle.notify();
  }, [handle, state]);
  return <CanvasStoreContext.Provider value={handle.store}>{children}</CanvasStoreContext.Provider>;
}

function useCanvasStore(): CanvasStore {
  const store = useContext(CanvasStoreContext);
  if (!store) {
    throw new Error("Canvas store hooks must be used within a CanvasProvider");
  }
  return store;
}

/** Canvas dispatch without subscribing to state. Stable for the provider's lifetime. */
export function useCanvasDispatch(): React.Dispatch<CanvasAction> {
  return useCanvasStore().dispatch;
}

/** Same as `useCanvasDispatch`, but null outside a CanvasProvider (e.g. the test-v6 page). */
export function useOptionalCanvasDispatch(): React.Dispatch<CanvasAction> | null {
  return useContext(CanvasStoreContext)?.dispatch ?? null;
}

/**
 * Subscribe to one slice of canvas state. The component re-renders only when the selected
 * value changes by `Object.is`, so the selector must return a primitive or a reference taken
 * from state, never a freshly built object or array.
 */
export function useCanvasSelector<T>(selector: (state: UnifiedCanvasState) => T): T {
  const store = useCanvasStore();
  const getSnapshot = () => selector(store.getState());
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/**
 * Read the latest canvas state at event time without subscribing to it. Call the returned
 * function inside event handlers and async callbacks, never during render.
 */
export function useCanvasStateGetter(): () => UnifiedCanvasState {
  return useCanvasStore().getState;
}
