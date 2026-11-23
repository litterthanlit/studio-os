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

import React, {
  createContext,
  useContext,
  useInsertionEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { CanvasAction } from "./canvas-reducer";
import type { UnifiedCanvasState } from "./unified-canvas-state";

type CanvasStore = {
  /** Committed state, for event handlers, effects and async callbacks. */
  getState: () => UnifiedCanvasState;
  /** State of the provider's latest render, for render-time reads (useCanvasSelector). */
  getRenderState: () => UnifiedCanvasState;
  subscribe: (listener: () => void) => () => void;
  dispatch: React.Dispatch<CanvasAction>;
};

type CanvasStoreHandle = {
  store: CanvasStore;
  /** Render phase: record the state the provider is rendering, for children in the same pass. */
  setRenderState: (state: UnifiedCanvasState) => void;
  /** Commit phase: the rendered state is now on screen. */
  commit: (state: UnifiedCanvasState) => void;
  /** Tell subscribers the state changed. No-op when it has not changed since the last call. */
  notify: () => void;
};

function createCanvasStore(
  initialState: UnifiedCanvasState,
  dispatch: React.Dispatch<CanvasAction>,
): CanvasStoreHandle {
  let rendered = initialState;
  let committed = initialState;
  let notified = initialState;
  const listeners = new Set<() => void>();
  return {
    store: {
      getState: () => committed,
      getRenderState: () => rendered,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      dispatch,
    },
    setRenderState: (state) => {
      rendered = state;
    },
    commit: (state) => {
      committed = state;
      rendered = state;
    },
    notify: () => {
      if (notified === committed) return;
      notified = committed;
      listeners.forEach((listener) => listener());
    },
  };
}

const CanvasStoreContext = createContext<CanvasStore | null>(null);

/**
 * `dispatch` must be stable for the provider's lifetime (the store keeps the first one).
 *
 * Why the store keeps two states, and why it does not tear:
 *
 * - `rendered` is written during the provider's render. A memoized child that renders in the
 *   same pass (its props changed) reads its slices from it, so its props and its slices come
 *   from the same state. Reading the committed state there would mix the new `item` prop with
 *   the previous selection for one commit.
 * - `committed` is written in an insertion effect, which runs only for a render React commits
 *   and runs before every layout effect in the tree. `getState()` (handlers, effects, async
 *   callbacks) therefore never returns the state of a render React discarded, and a child's
 *   layout effect already sees the state it was rendered with.
 * - The layout effect then wakes the subscribers React skipped, before paint.
 *
 * The render-phase write is safe only while the provider's state never changes in a render
 * React can yield or discard. Canvas state changes come from useReducer dispatches, which run
 * at blocking priority (sync, continuous, default lanes render without yielding and always
 * commit) unless they are wrapped in a transition. So canvas dispatches must not be wrapped in
 * `startTransition`/`useTransition`/`useDeferredValue`; scripts/canvas-memo-proof.ts checks the
 * editor sources for them. A blocking render that React commits leaves `rendered` equal to the
 * committed state, so a render pass that does not include the provider reads committed state.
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
  handle.setRenderState(state);
  useInsertionEffect(() => {
    handle.commit(state);
  }, [handle, state]);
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
  const getSnapshot = () => selector(store.getRenderState());
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

/**
 * Read the committed canvas state without subscribing to it. Call the returned function inside
 * event handlers, effects and async callbacks, never during render.
 */
export function useCanvasStateGetter(): () => UnifiedCanvasState {
  return useCanvasStore().getState;
}
