import { useReducer } from "react";
import { createRoot } from "react-dom/client";
import { CodeItemInspector } from "../../app/canvas-v1/components/inspector/CodeItemInspector";
import { WaitlistProvider, useOpenWaitlist } from "../../components/marketing-cursor/waitlist-dialog";
import { CanvasContext } from "../../lib/canvas/canvas-context";
import {
  canvasReducer, canRedoState, canUndoState, createInitialReducerState,
} from "../../lib/canvas/canvas-reducer";
import { createCodeItem, createEmptyCanvas, isCodeItem } from "../../lib/canvas/unified-canvas-state";

const initial = {
  ...createEmptyCanvas(),
  items: [createCodeItem({ id: "a", content: "Alpha" }), createCodeItem({ id: "b", content: "Bravo" })],
};

function Fixture() {
  const [state, dispatch] = useReducer(canvasReducer, initial, createInitialReducerState);
  const openWaitlist = useOpenWaitlist();
  const codes = state.items.filter(isCodeItem);
  const active = codes.find((item) => item.id === state.selection.selectedItemIds[0]);
  function reload() {
    dispatch({
      type: "APPLY_REMOTE_STATE",
      state: { ...initial, selection: state.selection, items: codes.map((item) => ({ ...item, content: "Remote" })) },
    });
  }
  return (
    <CanvasContext.Provider value={{
      state, dispatch, agentPresence: null, canUndo: canUndoState(state), canRedo: canRedoState(state),
    }}>
      <button id="open" onClick={openWaitlist}>Open</button>
      {codes.map(({ id }) => (
        <button key={id} id={id} onPointerDown={(event) => {
          // A canvas press changes selection before the browser can blur the field.
          event.preventDefault();
          dispatch({ type: "SELECT_ITEM", itemId: id });
        }}>{id}</button>
      ))}
      <button id="clear" onClick={() => dispatch({ type: "DESELECT_ALL" })}>Clear</button>
      <button id="undo" onClick={() => dispatch({ type: "UNDO" })}>Undo</button>
      <button id="reload" onClick={reload}>Reload</button>
      {active && <CodeItemInspector key={active.id} item={active} />}
      <output>{codes.map((item) => item.content).join("|")}</output>
    </CanvasContext.Provider>
  );
}

createRoot(document.body).render(<WaitlistProvider><Fixture /></WaitlistProvider>);
