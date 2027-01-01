/**
 * Facts on /privacy and /terms that only the owner can confirm.
 * Leave a fact as null until it is true. The page then shows its label as a highlighted blank,
 * and the `legal-blanks` check on GitHub fails with the list of what is missing.
 */
export type LegalFact = { label: string; value: string | null };

export const legalFacts = {
  effectiveDate: { label: "Effective date", value: null },
  legalName: { label: "Legal name", value: null },
  address: { label: "Postal address", value: null },
  registration: { label: "Company and VAT number, or “none”", value: null },
  // studio-os.io had no mail server on 1 January 2027, so privacy@studio-os.io could not receive mail.
  email: { label: "Working contact email", value: null },
  languages: { label: "Languages you answer in", value: null },
  minimumAge: { label: "Minimum age", value: null },
  governingLaw: { label: "Governing law, such as “Bulgarian law”", value: null },
  liabilityCap: { label: "Liability limit, in euros", value: null },
  // Vercel's Hobby plan has no data processing agreement and lets Vercel train on content unless the team opts out.
  // Write the sentence that is true once the plan and the team's Data Preferences are settled.
  vercelTerms: { label: "Vercel’s terms for your code, once its plan and training setting are confirmed", value: null },
} satisfies Record<string, LegalFact>;
