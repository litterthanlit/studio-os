export type Phase = "Discovery" | "Concept" | "Refine" | "Deliver";

export type ProjectFont = {
  family: string;
  source: "google" | "fontshare";
  category: "sans-serif" | "serif" | "display" | "handwriting" | "monospace";
};

export type Project = {
  id: string;
  name: string;
  client: string;
  phase: Phase;
  progress: number;
  leadImage: string;
  color?: string;
  convexProjectId?: string;
  palette: string[];
  lastActivity: string;
  references: number;
  fontsSelected: number;
  daysActive: number;
  headingFont?: ProjectFont;
  bodyFont?: ProjectFont;
  isDemo?: boolean;
};

export const PROJECTS: Project[] = [];

export const PHASE_STYLES: Record<Phase, string> = {
  Discovery:
    "bg-amber-500/25 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 transition-colors duration-300",
  Concept:
    "bg-purple-500/25 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300 transition-colors duration-300",
  Refine:
    "bg-sky-500/25 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300 transition-colors duration-300",
  Deliver:
    "bg-emerald-500/25 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 transition-colors duration-300",
};
