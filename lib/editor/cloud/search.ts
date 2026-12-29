/** Use the same name and path matching for the owner, the catalog and find_component. */
export function targets(file: string, name: string, words: string) {
  const text = (file + " " + name).toLowerCase();
  return words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).every(word => text.includes(word));
}
