// lib/components/live-component-ai-controls.ts
// Server-side AI contextual control selector constrained strictly to verified bindings in
// BindingInventory, with explicit labeled rules-fallback when no model key is present or
// model output fails strict validation.

import {
  hasModelKeyFor,
  modelFor,
  tracedCompletion,
  type ChatClient,
} from "@/lib/ai/model-router";
import { getSupportedBindingIds } from "./analyzer/ai-control-guard";
import { selectSuggestedControls } from "./live-component-controls";
import type {
  BindingInventory,
  SuggestedControlRef,
  SuggestedInspector,
} from "./live-component-types";

type AiRawResponse = {
  controls?: Array<{
    bindingId?: unknown;
    label?: unknown;
    rationale?: unknown;
  }>;
  needsCodeAction?: unknown;
};

function extractJsonObject(text: string): AiRawResponse | null {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as AiRawResponse;
  } catch {
    return null;
  }
}

/**
 * Generates contextual Suggested controls for a builder's natural-language intent using
 * Studio OS's configured AI model route ("classify"), strictly constrained to verified
 * editable/inherited bindings from `inventory`.
 *
 * - Strips any hallucinated, unverified, or non-editable binding IDs.
 * - Falls back transparently to deterministic keyword rules with `mode: "rules-fallback"`
 *   and an explicit `fallbackReason` when no model API key is configured or output is invalid.
 */
export async function generateAiSuggestedControls(
  inventory: BindingInventory,
  intent: string,
  options?: {
    maxControls?: number;
    router?: ChatClient;
    timeoutMs?: number;
  },
): Promise<SuggestedInspector> {
  const maxControls = options?.maxControls ?? 5;
  const cleanIntent = intent.trim();
  const supported = new Set(getSupportedBindingIds(inventory.bindings));
  const editableById = new Map(
    inventory.bindings
      .filter((b) => supported.has(b.id))
      .map((b) => [b.id, b]),
  );

  if (!cleanIntent || editableById.size === 0) {
    return selectSuggestedControls(
      inventory,
      cleanIntent,
      maxControls,
      "Empty intent or no editable bindings in verified inventory.",
    );
  }

  const model = modelFor("classify");
  if (!options?.router && !hasModelKeyFor("classify")) {
    return selectSuggestedControls(
      inventory,
      cleanIntent,
      maxControls,
      `No AI model key configured for route "classify" (${model}); using labeled rules fallback.`,
    );
  }

  const compactBindings = [...editableById.values()].map((b) => ({
    id: b.id,
    label: b.label,
    category: b.category,
    status: b.status,
    cssVar: b.cssVar,
    propName: b.propName,
    unit: b.displayUnit ?? b.nativeUnit,
    value: b.effectiveValue,
    guards: b.stateGuards,
  }));

  try {
    const completion = await tracedCompletion(
      "live-component-controls",
      {
        model,
        temperature: 0,
        max_tokens: 450,
        messages: [
          {
            role: "system",
            content: [
              "You select 2 to 5 UI inspector controls for a real React component.",
              "You MUST ONLY select bindingId values that exist verbatim in the provided verified bindings list.",
              "Never invent binding IDs, CSS variables, props, or units.",
              "If the user's request asks for a capability that does not exist in the verified bindings (e.g. a new interaction, modal, or shortcut), set needsCodeAction to a concise explanation.",
              'Return ONLY valid JSON: {"controls":[{"bindingId":"...","label":"...","rationale":"..."}],"needsCodeAction":null}.',
            ].join(" "),
          },
          {
            role: "user",
            content: JSON.stringify({
              componentId: inventory.componentId,
              intent: cleanIntent,
              maxControls,
              verifiedBindings: compactBindings,
            }),
          },
        ],
      },
      {
        router: options?.router,
        timeout: options?.timeoutMs ?? 12_000,
      },
    );

    const rawText = completion.choices?.[0]?.message?.content ?? "";
    const parsed = extractJsonObject(typeof rawText === "string" ? rawText : "");
    if (!parsed || !Array.isArray(parsed.controls)) {
      return selectSuggestedControls(
        inventory,
        cleanIntent,
        maxControls,
        "AI response was not valid control JSON; fell back to labeled rules selector.",
      );
    }

    const seen = new Set<string>();
    const verifiedControls: SuggestedControlRef[] = [];
    for (const item of parsed.controls) {
      if (!item || typeof item.bindingId !== "string") continue;
      const binding = editableById.get(item.bindingId);
      if (!binding || seen.has(binding.id)) continue;
      seen.add(binding.id);
      verifiedControls.push({
        bindingId: binding.id,
        label:
          typeof item.label === "string" && item.label.trim().length > 0
            ? item.label.trim().slice(0, 80)
            : binding.label,
        rationale:
          typeof item.rationale === "string" && item.rationale.trim().length > 0
            ? item.rationale.trim().slice(0, 180)
            : "Selected by AI from verified component bindings.",
      });
      if (verifiedControls.length >= maxControls) break;
    }

    if (verifiedControls.length === 0) {
      return selectSuggestedControls(
        inventory,
        cleanIntent,
        maxControls,
        "AI suggested no valid verified bindings; fell back to labeled rules selector.",
      );
    }

    const needsCodeAction =
      typeof parsed.needsCodeAction === "string" && parsed.needsCodeAction.trim().length > 0
        ? parsed.needsCodeAction.trim().slice(0, 200)
        : undefined;

    return {
      inventoryHash: inventory.inventoryHash,
      intent: cleanIntent,
      controls: verifiedControls,
      mode: "ai",
      model: completion.model || model,
      fallbackUsed: false,
      ...(needsCodeAction ? { needsCodeAction } : {}),
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : "AI call failed";
    return selectSuggestedControls(
      inventory,
      cleanIntent,
      maxControls,
      `AI selector unavailable (${msg.slice(0, 120)}); fell back to labeled rules selector.`,
    );
  }
}
