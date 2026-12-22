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
  olderIdeasLeftOut?: number;
  why?: string;
  notes?: string;
};

export type PastChoices = { howToUse: string; choices: PastChoice[]; olderChoicesLeftOut?: number };

const MAX_OVER_SAVED = 24;
const MAX_OVER_TOLD = 6;
const MAX_PAST_CHOICES = 10;

/** Cutting text at a length can split an emoji, and Convex refuses to save half of one. */
const whole = (text: string) => text.replace(/\p{Surrogate}/gu, "");
const clip = (text: string, max: number) => whole(text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const ideaFrom = ({ title, summary }: BrainstormOption): Idea => ({ title: whole(title), summary: clip(summary, 300) });
const titleKey = ({ title }: Idea) => title.trim().toLowerCase();

/**
 * An idea the pick grew from did not lose, so "over" leaves it out. Between rounds, a shared name means the
 * same idea again and the newest one counts. Within a round, options that share a name are still separate ideas.
 */
export function choiceFrom(direction: AgentDirection, pick: BrainstormOptionRef): Choice | undefined {
  const picked = resolveBrainstormOptionRef(direction, pick)?.option;
  if (!picked) return undefined;
  const rounds = (direction.messages ?? []).filter(({ options }) => options?.length);
  const kept = new Map<string, BrainstormOption>();
  let ref: BrainstormOptionRef | undefined = pick;
  while (ref) {
    const from = resolveBrainstormOptionRef(direction, ref);
    if (!from || kept.has(from.messageId)) break;
    kept.set(from.messageId, from.option);
    ref = rounds.find(({ id }) => id === from.messageId)?.basedOn;
  }
  const seen = new Set([...kept.values()].map(titleKey));
  const over: Idea[] = [];
  for (const { id, options = [] } of [...rounds].reverse()) {
    const winner = kept.get(id);
    const lost = options.filter((option) => option.id !== winner?.id
      && (!seen.has(titleKey(option)) || (winner && titleKey(option) === titleKey(winner))));
    over.push(...lost.map(ideaFrom));
    for (const option of lost) seen.add(titleKey(option));
  }
  const screen = direction.targetName?.trim();
  return {
    asked: clip(direction.prompt, 400),
    ...(screen ? { screen: whole(screen) } : {}),
    picked: { label: whole(picked.label), ...ideaFrom(picked) },
    over: over.slice(0, MAX_OVER_SAVED),
  };
}

/**
 * Approvals from before choices were saved can still be read from their thread, while it is there.
 * Rounds that came after the approval are still open, so they are not part of what was decided.
 */
export function savedChoice(approval: ApprovedChoice, directions: readonly AgentDirection[] = []): Choice | undefined {
  if (approval.choice) return approval.choice;
  const direction = directions.find(({ id }) => id === approval.directionId);
  if (!direction) return undefined;
  const messages = direction.messages?.filter(({ id, createdAt }) =>
    id === approval.pickedOptionMessageId || Date.parse(createdAt) <= approval.approvedAt);
  return choiceFrom({ ...direction, messages }, { optionMessageId: approval.pickedOptionMessageId, optionId: approval.optionId });
}

/** What an agent that was not there needs to know. Expects the current approvals, newest first. */
export function pastChoices(approvals: readonly ApprovedChoice[], directions?: readonly AgentDirection[]): PastChoices | undefined {
  const known = approvals.flatMap((approval) => {
    const choice = savedChoice(approval, directions);
    if (!choice) return [];
    const { asked, screen, picked: { title, summary }, over } = choice;
    const why = approval.reason?.trim();
    const notes = approval.annotations.trim();
    const untold = over.length - MAX_OVER_TOLD;
    return [{
      chosenOn: new Date(approval.approvedAt).toISOString().slice(0, 10),
      directionId: approval.directionId,
      ...(screen ? { screen } : {}),
      asked,
      chose: { title, summary },
      over: over.slice(0, MAX_OVER_TOLD),
      ...(untold > 0 ? { olderIdeasLeftOut: untold } : {}),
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
  const flat = (text: string) => text.trim().replace(/\s*\n\s*/g, " ");
  const line = (label: string, text?: string) => text?.trim() ? [`- ${label}: ${flat(text)}`] : [];
  const named = ({ title, summary }: Idea) => summary ? `${title}. ${summary}` : title;
  const entries = approvals.flatMap((approval) => {
    const choice = savedChoice(approval, directions);
    if (!choice) return [];
    const day = new Date(approval.approvedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return [[
      `## ${flat(choice.picked.title)}${choice.screen ? ` · ${flat(choice.screen)}` : ""}`, "",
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
