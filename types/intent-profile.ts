export type IntentBusinessGoal =
  | "portfolio"
  | "conversion"
  | "launch"
  | "editorial"
  | "commerce"
  | "community"
  | "documentation"
  | "app-ui"
  | "component-system"
  | "unknown";

export type IntentOutputType =
  | "marketing-site"
  | "web-app-ui"
  | "mobile-app-ui"
  | "component"
  | "component-gallery"
  | "multi-page-site";

export type IntentReferenceRole =
  | "layout"
  | "palette"
  | "typography"
  | "mood"
  | "imagery"
  | "component"
  | "interaction";

export type IntentProfile = {
  summary: string;
  audience?: string;
  businessGoal: IntentBusinessGoal;
  outputType: IntentOutputType;
  contentPriority: string[];
  mustInclude: string[];
  mustAvoid: string[];
  referenceRoles: Array<{
    referenceId: string;
    role: IntentReferenceRole;
    weight: "primary" | "default" | "muted";
    rationale?: string;
  }>;
  literalness: "loose-inspiration" | "balanced" | "close-match";
  copyTone: string;
  successCriteria: string[];
  userLanguage: string;
  confidence: number;
  warnings: string[];
};

// Route by the requested artifact first. A landing page advertising an app
// should never start a multi-screen generation run.
function classifyOutput(text: string, siteType?: string): IntentOutputType {
  if (siteType && siteType !== "auto") return "marketing-site";
  if (/\b(landing page|marketing site|home ?page|website|waitlist page|portfolio|documentation)\b/.test(text)) {
    return "marketing-site";
  }
  if (/\b(component gallery|components)\b/.test(text)) return "component-gallery";
  if (/\bcomponent\b/.test(text)) return "component";

  const app = /\b(apps?|application|dashboard|interface)\b/.test(text);
  const screen = /\b(screens?|flow|onboarding|checkout|ui)\b/.test(text);
  const mobile = /\b(mobile|phone)\b/.test(text) && (app || screen);
  if (mobile || /\b(ios|iphone|android|tab bar|375px)\b/.test(text)) return "mobile-app-ui";
  return app ? "web-app-ui" : "marketing-site";
}

function classifyGoal(text: string, output: IntentOutputType): IntentBusinessGoal {
  if (output === "web-app-ui" || output === "mobile-app-ui") return "app-ui";
  if (/\b(portfolio|work|case stud(?:y|ies))\b/.test(text)) return "portfolio";
  if (/\b(launch|waitlist|coming soon)\b/.test(text)) return "launch";
  if (/\b(shop|shopping|e?commerce|buy|collections?)\b/.test(text)) return "commerce";
  if (/\b(docs|documentation|guides?)\b/.test(text)) return "documentation";
  if (/\b(editorial|magazine|issue|story|stories|blog)\b/.test(text)) return "editorial";
  if (/\b(convert|sign ?up|trial|leads?)\b/.test(text)) return "conversion";
  return "unknown";
}

export function extractIntentProfile(args: {
  prompt: string;
  siteType?: string;
  projectBrief?: string;
  references?: Array<{
    id?: string;
    annotation?: string;
    weight?: "primary" | "default" | "muted";
  }>;
}): IntentProfile {
  const text = [args.prompt, args.siteType, args.projectBrief]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .replace(/[-_\s]+/g, " ");
  const outputType = classifyOutput(text, args.siteType);
  const businessGoal = classifyGoal(text, outputType);

  const contentPriority = [
    businessGoal === "portfolio" ? "work samples" : "",
    /\bpricing\b/.test(text) ? "pricing" : "",
    /\b(waitlist|sign ?up|trial)\b/.test(text) ? "primary CTA" : "",
    /\b(story|stories|editorial|magazine)\b/.test(text) ? "editorial narrative" : "",
    /\b(products?|features?)\b/.test(text) ? "product value" : "",
  ].filter(Boolean);

  const mustAvoid = [
    businessGoal === "portfolio" ? "pricing section unless explicitly requested" : "",
    businessGoal === "editorial" ? "generic SaaS feature grids" : "",
    businessGoal === "editorial" ? "logo bars and stats rows" : "",
  ].filter(Boolean);

  const referenceRoles = (args.references ?? []).map((reference, index) => ({
    referenceId: reference.id ?? `reference-${index + 1}`,
    role: inferReferenceRole(reference.annotation ?? args.prompt),
    weight: reference.weight ?? "default",
    rationale: reference.annotation,
  }));

  return {
    summary: args.projectBrief || args.prompt,
    businessGoal,
    outputType,
    contentPriority: contentPriority.length > 0 ? contentPriority : ["clear page hierarchy"],
    mustInclude: [],
    mustAvoid,
    referenceRoles,
    literalness: referenceRoles.some((ref) => ref.weight === "primary") ? "balanced" : "loose-inspiration",
    copyTone: businessGoal === "editorial" ? "editorial" : businessGoal === "portfolio" ? "personal and specific" : "clear",
    successCriteria: ["matches structural intent", "honors reference taste", "avoids category leakage"],
    userLanguage: args.prompt,
    confidence: text.trim().length > 24 ? 0.7 : 0.45,
    warnings: businessGoal === "unknown" ? ["Intent is broad; using conservative marketing-site defaults."] : [],
  };
}

function inferReferenceRole(text: string): IntentReferenceRole {
  const lower = text.toLowerCase();
  if (lower.includes("layout") || lower.includes("composition")) return "layout";
  if (lower.includes("color") || lower.includes("palette")) return "palette";
  if (lower.includes("type") || lower.includes("font")) return "typography";
  if (lower.includes("photo") || lower.includes("image")) return "imagery";
  if (lower.includes("button") || lower.includes("component")) return "component";
  return "mood";
}
