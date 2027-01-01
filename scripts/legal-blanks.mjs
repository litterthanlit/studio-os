// Fails while lib/legal.ts has a fact only the owner can give, so a blank can't be published by accident.
import { legalFacts } from "../lib/legal.ts";

const blanks = Object.values(legalFacts).filter((fact) => !fact.value?.trim());
if (blanks.length) {
  console.error(`Fill these in lib/legal.ts before publishing:\n${blanks.map((fact) => `- ${fact.label}`).join("\n")}`);
  process.exit(1);
}
console.log("No blanks left on the legal pages.");
