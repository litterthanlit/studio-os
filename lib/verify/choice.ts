import { resolveBrainstormOptionRef } from "../canvas/agent-direction";
import type { AgentDirection, BrainstormOption, BrainstormOptionRef } from "../canvas/unified-canvas-state";

type Idea = { title: string; summary: string };

/** What the builder chose, saved with the approval so it outlives the thread. Their reason sits beside it, in their words. */
export type Choice = {
  asked: string;
  screen?: string;
  picked: Idea & { label: string };
  /** Ideas from the same thread that were not chosen, newest round first. */
  over: Idea[];
};

/** The parts of an approval that say what was chosen. */
export type ApprovedChoice = {
  directionId: string;
  pickedOptionMessageId: string;
  optionId: string;
  approvedAt: number;
  annotations: string;
  reason?: string;
  choice?: Choice;
};

export type PastChoice = {
  chosenOn: string;
  directionId: string;
  screen?: string;
  asked: string;
  chose: Idea;
  over: Idea[];
  why?: string;
  notes?: string;
};

export type PastChoices = { howToUse: string; choices: PastChoice[]; olderChoicesLeftOut?: number };

const MAX_OVER = 6;
const MAX_PAST_CHOICES = 10;

const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
const ideaFrom = ({ title, summary }: BrainstormOption): Idea => ({ title, summary: clip(summary, 300) });
const titleKey = ({ title }: Idea) => title.trim().toLowerCase();

/** An idea the pick grew from did not lose, so "over" leaves it out. */
export function choiceFrom(direction: AgentDirection, pick: BrainstormOptionRef): Choice | undefined {
  const picked = resolveBrainstormOptionRef(direction, pick)?.option;
  if (!picked) return undefined;
  const rounds = (direction.messages ?? []).filter(({ options }) => options?.length);
  const kept = new Set<string>();
  const walked = new Set<string>();
  let ref: BrainstormOptionRef | undefined = pick;
  while (ref) {
    const from = resolveBrainstormOptionRef(direction, ref);
    if (!from || walked.has(from.messageId)) break;
    walked.add(from.messageId);
    kept.add(titleKey(from.option));
    ref = rounds.find(({ id }) => id === from.messageId)?.basedOn;
  }
  const over = new Map<string, Idea>();
  for (const option of [...rounds].reverse().flatMap(({ options }) => options ?? [])) {
    const key = titleKey(option);
    if (!kept.has(key) && !over.has(key)) over.set(key, ideaFrom(option));
  }
  const screen = direction.targetName?.trim();
  return {
    asked: clip(direction.prompt, 400),
    ...(screen ? { screen } : {}),
    picked: { label: picked.label, ...ideaFrom(picked) },
    over: [...over.values()].slice(0, MAX_OVER),
  };
}

/** Approvals from before choices were saved can still be read from their thread, while it is there. */
export function savedChoice(approval: ApprovedChoice, directions: readonly AgentDirection[] = []): Choice | undefined {
  if (approval.choice) return approval.choice;
  const direction = directions.find(({ id }) => id === approval.directionId);
  return direction && choiceFrom(direction, { optionMessageId: approval.pickedOptionMessageId, optionId: approval.optionId });
}

/** What an agent that was not there needs to know. Expects the current approvals, newest first. */
export function pastChoices(approvals: readonly ApprovedChoice[], directions?: readonly AgentDirection[]): PastChoices | undefined {
  const known = approvals.flatMap((approval) => {
    const choice = savedChoice(approval, directions);
    if (!choice) return [];
    const { asked, screen, picked: { title, summary }, over } = choice;
    const why = approval.reason?.trim();
    const notes = approval.annotations.trim();
    return [{
      chosenOn: new Date(approval.approvedAt).toISOString().slice(0, 10),
      directionId: approval.directionId,
      ...(screen ? { screen } : {}),
      asked,
      chose: { title, summary },
      over,
      ...(why ? { why: clip(why, 1000) } : {}),
      ...(notes ? { notes: clip(notes, 500) } : {}),
    }];
  });
  if (known.length === 0) return undefined;
  const left = known.length - MAX_PAST_CHOICES;
  return {
    howToUse:
      "The builder approved these. Follow them on the same screen and on similar ones, and let a newer choice win. Do not offer an idea from \"over\" again unless the builder asks for it or something changed, and then say what changed. When a choice shapes your work, say which one in one short line, with its \"why\". \"why\" holds the builder’s own words. If it is missing they gave no reason, so never supply one. What the builder asks for now always comes first.",
    choices: known.slice(0, MAX_PAST_CHOICES),
    ...(left > 0 ? { olderChoicesLeftOut: left } : {}),
  };
}

/** The same record as text the builder can keep in their repo. Empty when no choice stands. */
export function choicesAsText(approvals: readonly ApprovedChoice[], directions?: readonly AgentDirection[]): string {
  const line = (label: string, text?: string) => text?.trim() ? [`- ${label}: ${text.trim().replace(/\s*\n\s*/g, " ")}`] : [];
  const named = ({ title, summary }: Idea) => summary ? `${title}. ${summary}` : title;
  const entries = approvals.flatMap((approval) => {
    const choice = savedChoice(approval, directions);
    if (!choice) return [];
    const day = new Date(approval.approvedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    return [[
      `## ${choice.picked.title}${choice.screen ? ` · ${choice.screen}` : ""}`, "",
      ...line("Date", day),
      ...line("Asked", choice.asked),
      ...line("Chose", named(choice.picked)),
      ...choice.over.flatMap((lost) => line("Not chosen", named(lost))),
      ...line("Why", approval.reason),
      ...line("Notes", approval.annotations),
    ].join("\n")];
  });
  if (!entries.length) return "";
  return ["# Design choices", "Approved in Studio OS, newest first. Follow these on similar screens unless the builder asks for something else.", ...entries].join("\n\n") + "\n";
}
