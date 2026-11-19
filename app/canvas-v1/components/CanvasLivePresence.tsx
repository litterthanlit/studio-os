"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useCanvas } from "@/lib/canvas/canvas-context";
import { isConvexCanvasSyncConfigured } from "@/lib/canvas/canvas-convex-sync";
import {
  livePresence,
  sameSelection,
  selectionFromCanvasState,
  type PresenceRow,
  type PresenceSelection,
} from "@/lib/canvas/live-presence";
import { useConvexProjectId } from "@/lib/canvas/use-convex-project-id";

type RectBox = {
  left: number;
  top: number;
  width: number;
  height: number;
};

const CLOCK_TICK_MS = 10_000;
const SELECTION_DEBOUNCE_MS = 500;
const HEARTBEAT_MS = 20_000;

export function CanvasLivePresence({ projectId }: { projectId: string }) {
  const { state } = useCanvas();
  const configured = isConvexCanvasSyncConfigured();
  const currentUser = useQuery(api.users.current, configured ? {} : "skip");
  const convexProjectId = useConvexProjectId(projectId, configured && Boolean(currentUser));
  const rows = useQuery(
    api.presence.listForProject,
    convexProjectId ? { projectId: convexProjectId as Id<"projects"> } : "skip",
  ) as PresenceRow[] | undefined;
  const publish = useMutation(api.presence.publish);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const agent = livePresence(rows, "agent", nowMs);
  const agentOnline = Boolean(convexProjectId && agent);

  const currentSelection = useMemo(
    () => selectionFromCanvasState(state.selection),
    [state.selection],
  );
  const currentSelectionRef = useRef<PresenceSelection>(currentSelection);
  useEffect(() => {
    currentSelectionRef.current = currentSelection;
  }, [currentSelection]);

  const lastSentRef = useRef<PresenceSelection | undefined>(undefined);

  // Send once immediately when an agent first appears, then heartbeat every 20s.
  useEffect(() => {
    if (!convexProjectId || !agentOnline) {
      lastSentRef.current = undefined;
      return;
    }

    const projectArg = convexProjectId as Id<"projects">;
    const sendNow = () => {
      const next = currentSelectionRef.current;
      lastSentRef.current = next;
      void publish({ projectId: projectArg, selection: next }).catch(() => undefined);
    };

    sendNow();
    const heartbeat = window.setInterval(sendNow, HEARTBEAT_MS);
    return () => {
      window.clearInterval(heartbeat);
    };
  }, [convexProjectId, agentOnline, publish]);

  // Debounced publish (500ms) on selection changes while an agent is live.
  useEffect(() => {
    if (!convexProjectId || !agentOnline) return;
    if (sameSelection(lastSentRef.current, currentSelection)) return;

    const projectArg = convexProjectId as Id<"projects">;
    const timer = window.setTimeout(() => {
      if (sameSelection(lastSentRef.current, currentSelection)) return;
      lastSentRef.current = currentSelection;
      void publish({ projectId: projectArg, selection: currentSelection }).catch(() => undefined);
    }, SELECTION_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [convexProjectId, agentOnline, currentSelection, publish]);

  const agentNodeKey =
    agent?.selection?.nodeIds && agent.selection.nodeIds.length > 0
      ? agent.selection.nodeIds.join("\u0000")
      : "";

  const [rects, setRects] = useState<RectBox[]>([]);

  useLayoutEffect(() => {
    if (!convexProjectId || !agentNodeKey) return;

    const nodeIds = agentNodeKey.split("\u0000");

    function measure() {
      const next: RectBox[] = [];
      for (const nodeId of nodeIds) {
        const elements = document.querySelectorAll(`[data-node-id="${CSS.escape(nodeId)}"]`);
        elements.forEach((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 && rect.height <= 0) return;
          next.push({
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          });
        });
      }
      setRects(next);
    }

    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  }, [convexProjectId, agentNodeKey, state.viewport, state.items]);

  if (!convexProjectId || !agent || !agentNodeKey || rects.length === 0) {
    return null;
  }

  const first = rects[0];
  return (
    <>
      {rects.map((rect, index) => (
        <div
          key={`${index}:${rect.left}:${rect.top}:${rect.width}:${rect.height}`}
          aria-hidden="true"
          data-agent-selection="true"
          style={{
            position: "fixed",
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            border: "1.5px solid #4B57DB",
            borderRadius: 2,
            pointerEvents: "none",
            zIndex: 39,
          }}
        />
      ))}
      <div
        role="status"
        aria-live="polite"
        style={{
          position: "fixed",
          left: first.left,
          top: Math.max(4, first.top - 20),
          background: "#4B57DB",
          color: "#FFFFFF",
          fontFamily: "'IBM Plex Mono', monospace",
          fontSize: 10,
          letterSpacing: "1px",
          textTransform: "uppercase",
          lineHeight: 1,
          padding: "4px 6px",
          borderRadius: 2,
          pointerEvents: "none",
          zIndex: 39,
          whiteSpace: "nowrap",
        }}
      >
        {agent.note ? `Agent · ${agent.note}` : "Agent"}
      </div>
    </>
  );
}
