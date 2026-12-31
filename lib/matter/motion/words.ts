const ONES = [
  "no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
];

/** A count in words up to twenty, digits above: "three", "37". Nought is "no" ("no files"); pass "none" where it stands alone ("none of seven"). */
export const inWords = (n: number, nought = "no") => (n === 0 ? nought : (ONES[n] ?? String(n)));

/** The words with a capital, to start a sentence. */
export const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
