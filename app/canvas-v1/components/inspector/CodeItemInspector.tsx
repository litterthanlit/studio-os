"use client";

import * as React from "react";
import { useCanvas } from "@/lib/canvas/canvas-context";
import {
  CODE_LANGUAGES,
  type CodeItem,
} from "@/lib/canvas/unified-canvas-state";
import {
  InspectorSection,
  InspectorTextInput,
  InspectorTextarea,
  InspectorSelect,
} from "./InspectorField";

export function CodeItemInspector({ item }: { item: CodeItem }) {
  const { dispatch } = useCanvas();
  const [name, setName] = React.useState(item.name);
  const [content, setContent] = React.useState(item.content);
  const pendingEdit = React.useRef<number | undefined>(undefined);
  const inspector = React.useRef<HTMLDivElement>(null);

  // Canvas drags prevent native blur and can unmount this inspector on pointerdown.
  // Commit through the normal blur handlers before the selection changes.
  React.useEffect(() => {
    function blurOnOutsidePress(event: PointerEvent) {
      if (event.button !== 0 || !(event.target instanceof Node)) return;
      const root = inspector.current;
      if (!root || root.contains(event.target)) return;
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      if (root.contains(field)) field.blur();
    }
    document.addEventListener("pointerdown", blurOnOutsidePress, true);
    return () => document.removeEventListener("pointerdown", blurOnOutsidePress, true);
  }, []);

  React.useEffect(() => {
    setName(item.name);
  }, [item.id, item.name]);

  // A new selection, undo or remote edit invalidates the previous draft.
  React.useEffect(() => {
    setContent(item.content);
    return () => window.clearTimeout(pendingEdit.current);
  }, [item.id, item.content]);

  function commitContent(next: string) {
    window.clearTimeout(pendingEdit.current);
    if (next === item.content) return;
    dispatch({ type: "PUSH_HISTORY", description: "Edit code" });
    dispatch({ type: "UPDATE_ITEM", itemId: item.id, changes: { content: next } });
  }

  return (
    <div ref={inspector} className="px-4 pb-4">
      <InspectorSection label="Code">
        <InspectorTextInput
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const next = name.trim() || "Code";
            setName(next);
            if (next === item.name) return;
            dispatch({ type: "PUSH_HISTORY", description: "Rename code" });
            dispatch({
              type: "UPDATE_ITEM",
              itemId: item.id,
              changes: { name: next } as Partial<CodeItem>,
            });
          }}
          placeholder="Label"
        />
        <div className="mt-2">
          <InspectorSelect
            value={item.language}
            onChange={(e) => {
              dispatch({ type: "PUSH_HISTORY", description: "Set code language" });
              dispatch({
                type: "UPDATE_ITEM",
                itemId: item.id,
                changes: { language: e.target.value } as Partial<CodeItem>,
              });
            }}
          >
            {!CODE_LANGUAGES.includes(item.language as typeof CODE_LANGUAGES[number]) && (
              <option value={item.language}>{item.language}</option>
            )}
            {CODE_LANGUAGES.map((language) => (
              <option key={language} value={language}>
                {language}
              </option>
            ))}
          </InspectorSelect>
        </div>
      </InspectorSection>

      <InspectorSection label="Content">
        <InspectorTextarea
          value={content}
          rows={12}
          spellCheck={false}
          className="min-h-[180px] font-mono"
          placeholder="Paste code or spec…"
          onChange={(e) => {
            const next = e.target.value;
            setContent(next);
            window.clearTimeout(pendingEdit.current);
            pendingEdit.current = window.setTimeout(() => commitContent(next), 400);
          }}
          onBlur={(e) => commitContent(e.currentTarget.value)}
        />
      </InspectorSection>
    </div>
  );
}
