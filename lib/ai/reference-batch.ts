export const MAX_TAG_URL_LENGTH = 4096;

// Both the editor and server analyze independent images. Bound provider load
// while keeping results in reference order, even when requests finish out of order.
export async function mapReferenceBatch<T, R>(
  references: readonly T[],
  analyze: (reference: T) => Promise<R>,
  delayMs = 0,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;

  async function worker() {
    while (next < references.length) {
      const index = next++;
      results[index] = await analyze(references[index]);
      if (delayMs > 0 && next < references.length) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  // A requested delay applies between calls across the entire batch.
  const concurrency = delayMs > 0 ? 1 : 3;
  await Promise.all(Array.from({ length: Math.min(concurrency, references.length) }, worker));
  return results;
}
