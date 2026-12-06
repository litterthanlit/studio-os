// lib/repo/repo-variables.ts
// Design variables that come from a linked repo. Each token carries `repoValues`, what the repo said
// at the last create or Re-sync, so the next Re-sync can tell the designer's edits from the repo's.
// The baseline lives in the canvas: it undoes with the variables and travels with the Convex document.

import {
  MAX_DESIGN_VARIABLES,
  sanitizeDesignVariableStore,
  type DesignVariable,
  type DesignVariableStore,
} from "@/lib/canvas/design-variables";

/** The analysis's store with every token marked as the repo's (onboarding's starter canvas). */
export function withRepoBaseline(store: DesignVariableStore): DesignVariableStore {
  return {
    ...store,
    variables: store.variables.map((variable) => ({ ...variable, repoValues: { ...variable.values } })),
    repoVariableIds: store.variables.map((variable) => variable.id),
  };
}

function sameValues(a: Record<string, string | number> | undefined, b: Record<string, string | number>): boolean {
  if (!a) return false;
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
}

/**
 * The canvas's variables after a Re-sync. Per mode, a value still equal to the token's `repoValues`
 * takes the repo's new value; a value the designer changed is kept. A token without `repoValues`
 * (the designer's own, or from before baselines existed) is kept as it is, and adopts the repo's
 * values as its baseline when they already match. A token new in the repo is added unless the
 * canvas has one with its id, name or CSS variable, or it was in the repo last time
 * (`repoVariableIds`), which means the designer deleted it. With no `repoVariableIds` at all
 * (linked before they existed) nothing is added, since a deletion cannot be told apart. Modes and
 * the active mode stay the canvas's.
 */
export function mergeRepoVariables(current: DesignVariableStore | undefined, nextRaw: DesignVariableStore): DesignVariableStore {
  const next = sanitizeDesignVariableStore(nextRaw) ?? nextRaw;
  if (!current) return withRepoBaseline(next);
  const modeIds = current.modes.map((mode) => mode.id);
  const forModes = (values: DesignVariable["values"], fallback?: string | number) => {
    const out: DesignVariable["values"] = {};
    for (const mode of modeIds) {
      const value = values[mode] ?? fallback;
      if (value !== undefined) out[mode] = value;
    }
    return out;
  };
  const repoById = new Map(next.variables.map((variable) => [variable.id, variable]));
  const variables = current.variables.map((variable): DesignVariable => {
    const repo = repoById.get(variable.id);
    if (!repo) return variable;
    if (!variable.repoValues) {
      // No baseline (linked before baselines existed, or the designer's own token): adopt the repo's
      // values as the baseline only where they already match, so no designer edit is overridden.
      const repoValues = forModes(repo.values);
      return Object.keys(repoValues).length > 0 && sameValues(variable.values, repoValues)
        ? { ...variable, repoValues }
        : variable;
    }
    const values = { ...variable.values };
    for (const [mode, value] of Object.entries(repo.values)) {
      if (mode in values && values[mode] === variable.repoValues[mode]) values[mode] = value;
    }
    const repoValues = forModes(repo.values);
    if (sameValues(variable.values, values) && sameValues(variable.repoValues, repoValues)) return variable;
    return { ...variable, values, repoValues };
  });
  // A token is on the canvas when its id, name or CSS variable is (a designer may rename one).
  const have = new Set(current.variables.flatMap((variable) => [variable.id, variable.name.toLowerCase(), variable.cssVar]));
  // In the repo last time but not on the canvas: the designer deleted it. With no repoVariableIds
  // (linked before they existed) a missing token cannot be told apart from a deleted one, so nothing
  // is added this time rather than bring deletions back; the ids recorded below let later Re-syncs
  // add tokens that are really new.
  const wasInRepo = current.repoVariableIds ? new Set(current.repoVariableIds) : null;
  for (const repo of next.variables) {
    if (!wasInRepo || variables.length >= MAX_DESIGN_VARIABLES) break;
    if (have.has(repo.id) || have.has(repo.name.toLowerCase()) || have.has(repo.cssVar) || wasInRepo.has(repo.id)) continue;
    const values = forModes(repo.values, repo.values[next.activeModeId] ?? Object.values(repo.values)[0]);
    if (Object.keys(values).length === 0) continue;
    // The baseline is what the repo said, so only its own modes: a canvas mode the repo lacks
    // got a stand-in value, and the next Re-sync must not take that for a designer edit.
    variables.push({ ...repo, values, repoValues: forModes(repo.values) });
  }
  return { ...current, variables, repoVariableIds: next.variables.map((variable) => variable.id) };
}
