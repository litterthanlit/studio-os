/** What a file exports that can be drawn. */
export function componentsIn(source: string): string[] {
  const names = [...source.matchAll(/^export\s+(?:async\s+)?(?:function|const|class)\s+([A-Z]\w*)/gm)].map(([, n]) => n).filter((n) => /[a-z]/.test(n));
  return /^export\s+default\b/m.test(source) ? ["default", ...names] : names;
}
