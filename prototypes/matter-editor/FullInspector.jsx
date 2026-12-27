import React from "react";
import { DesignNodeInspector } from "../../app/canvas-v1/components/inspector/DesignNodeInspector";
import { CanvasContext } from "../../lib/canvas/canvas-context";
import {
  canvasReducer,
  createInitialReducerState,
} from "../../lib/canvas/canvas-reducer";
import { createEmptyCanvas } from "../../lib/canvas/unified-canvas-state";
import { INTERACTION_STATE_LABELS } from "../../lib/canvas/interaction-states";

const interactionStates = Object.fromEntries(
  Object.entries(INTERACTION_STATE_LABELS).map(([state, label]) => [
    label,
    state,
  ]),
);

// Remount the inspector's field drafts and history burst on selection changes.
export function FullInspector(props) {
  return <InspectorSession key={props.node.id} {...props} />;
}

function InspectorSession({
  node,
  variables,
  zoom,
  forced,
  force,
  onEdit,
  dark,
}) {
  // The host owns the live DOM and undo stack. Project the selected part into
  // one in-memory canvas without mounting cloud sync or a second persistence layer.
  const [canvas] = React.useState(() =>
    createInitialReducerState(createEmptyCanvas()),
  );
  const artboard = {
    kind: "artboard",
    id: "matter",
    siteId: "matter",
    name: "Send money",
    x: 0,
    y: 0,
    width: 816,
    height: 900,
    zIndex: 1,
    locked: false,
    breakpoint: "desktop",
    pageTree: {
      id: "inspector-root",
      name: "Screen",
      type: "frame",
      style: { display: "flex", flexDirection: "column", width: "fill" },
      children: [node],
    },
  };
  const state = {
    ...canvas,
    variables,
    items: [artboard],
    viewport: { ...canvas.viewport, zoom },
    activeInteractionState: interactionStates[forced] ?? "default",
    selection: {
      selectedItemIds: [artboard.id],
      activeItemId: artboard.id,
      selectedNodeIds: [node.id],
      selectedNodeId: node.id,
    },
  };

  const boundary = React.useRef(true);
  // A slow scrub can outlast the inspector’s 400 ms keyboard history burst.
  // Keep the entire pointer gesture together even when the pointer leaves the rail.
  const gesture = React.useRef(null);
  React.useEffect(() => {
    const end = (event) => {
      if (event.type === "blur" || gesture.current === event.pointerId) {
        gesture.current = null;
      }
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
  }, []);
  const live = React.useRef(null);
  React.useLayoutEffect(() => {
    live.current = { state, onEdit, force };
    return () => {
      live.current = null;
    };
  });

  const dispatch = React.useCallback((action) => {
    const session = live.current;
    if (!session) return;
    if (action.type === "PUSH_HISTORY") {
      // A history marker can precede a no-op, or several writes in one drag.
      // Consume it only when the reducer actually changes the selected part.
      if (gesture.current === null) boundary.current = true;
      return;
    }
    const before = session.state;
    const after = canvasReducer(before, action);
    // A token bind dispatches the store and style synchronously. Each action
    // must see the preceding one before React commits the next render.
    session.state = after;
    if (action.type === "SET_INTERACTION_STATE") {
      session.force(INTERACTION_STATE_LABELS[after.activeInteractionState]);
      return;
    }
    const from = before.items[0].pageTree.children[0];
    const to = after.items[0].pageTree.children[0];
    if (from === to || JSON.stringify(from) === JSON.stringify(to)) return;
    const start = boundary.current;
    boundary.current = false;
    session.onEdit(from, to, after.variables, start);
  }, []);

  return (
    <div className="editor-shell" data-editor-theme={dark ? "dark" : "light"}>
      <div
        className="editor-inspector"
        onPointerDownCapture={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          gesture.current = e.pointerId;
          boundary.current = true;
        }}
      >
        <CanvasContext.Provider
          value={{
            state,
            dispatch,
            canUndo: false,
            canRedo: false,
            agentPresence: null,
          }}
        >
          <DesignNodeInspector
            artboard={artboard}
            nodes={[node]}
            documentColors={[]}
          />
        </CanvasContext.Provider>
      </div>
    </div>
  );
}
