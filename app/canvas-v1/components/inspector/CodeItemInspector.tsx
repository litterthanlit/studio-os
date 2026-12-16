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

const TYPING_IDLE_MS = 400;

export function CodeItemInspector({ item }: { item: CodeItem }) {
  const { dispatch, canUndo } = useCanvas();
  const lastEdit = React.useRef<{
    field: "name" | "content";
    value: string;
    time: number;
  } | null>(null);

  // Apply input immediately so selection changes and remote reloads cannot
  // redirect a pending write. Group only the undo snapshots while typing.
  function edit(field: "name" | "content", value: string) {
    if (value === item[field]) return;
    const previous = lastEdit.current;
    const time = performance.now();
    if (
      !canUndo ||
      previous?.field !== field ||
      previous.value !== item[field] ||
      (field === "content" && time - previous.time >= TYPING_IDLE_MS)
    ) {
      dispatch({ type: "PUSH_HISTORY", description: field === "name" ? "Rename code" : "Edit code" });
    }
    lastEdit.current = { field, value, time };
    dispatch({
      type: "UPDATE_ITEM",
      itemId: item.id,
      changes: { [field]: value },
    });
  }

  return (
    <div className="px-4 pb-4">
      <InspectorSection label="Code">
        <InspectorTextInput
          value={item.name}
          onChange={(e) => edit("name", e.target.value)}
          onBlur={() => {
            edit("name", item.name.trim() || "Code");
            lastEdit.current = null;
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
          value={item.content}
          rows={12}
          spellCheck={false}
          className="min-h-[180px] font-mono"
          placeholder="Paste code or spec…"
          onChange={(e) => edit("content", e.target.value)}
          onBlur={() => { lastEdit.current = null; }}
        />
      </InspectorSection>
    </div>
  );
}
