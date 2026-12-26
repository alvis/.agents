import { dispositionOf } from "./disposition.ts";

import type { Disposition } from "./disposition.ts";
import type { AnswerLine, Mark } from "./reply.ts";

/** what each mark says while its question is open. */
export const MARK_WORD: Record<Mark, string> = {
  call: "Your call",
  follows: "Follows from the principle",
  words: "Needs your words",
  check: "Check your reading",
};

/** the word each settled state opens its row with. */
const SETTLED_WORD: Partial<Record<Disposition, string>> = {
  confirmed: "Confirmed",
  changed: "Changed",
  answered: "Answered",
};

/**
 * the picture each mark and each settled state is drawn with.
 *
 * every one is a different shape, so the state survives greyscale: a diamond
 * asks for judgement, a ring follows, ruled lines want words, and a filled
 * shape is one the reader has settled.
 */
const GLYPH: Record<Mark | "confirmed" | "changed" | "answered" | "unneeded", string> = {
  call: '<path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" fill="none" stroke="var(--ui-ink)" stroke-width="1.75"/>',
  follows: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="var(--ui-control)" stroke-width="1.75"/>',
  words: '<path d="M3 4.5h10M3 8h10M3 11.5h6" fill="none" stroke="var(--ui-control)" stroke-width="1.75" stroke-linecap="round"/>',
  check: '<path d="M8 1.8 14.2 13.5H1.8Z" fill="none" stroke="var(--ui-control)" stroke-width="1.75" stroke-linejoin="round"/>',
  confirmed: '<circle cx="8" cy="8" r="7" fill="var(--ui-positive)"/><path d="m4.8 8.2 2.2 2.2 4.2-4.6" fill="none" stroke="var(--ui-raised)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>',
  changed: '<path d="M8 .8 15.2 8 8 15.2.8 8Z" fill="var(--ui-amber)"/><path d="M5 6.6h6M5 9.4h6" stroke="var(--ui-raised)" stroke-width="1.75" stroke-linecap="round"/>',
  answered: '<circle cx="8" cy="8" r="7" fill="var(--ui-accent)"/><circle cx="8" cy="8" r="2.5" fill="var(--ui-raised)"/>',
  unneeded: '<path d="M4 8h8" stroke="var(--ui-control)" stroke-width="1.75" stroke-linecap="round"/>',
};

/**
 * draws the glyph for a mark or a state
 * @param kind the mark of an open question, or the state of a settled one
 * @returns the glyph as SVG, hidden from assistive technology because the
 *   words beside it say the same
 */
export function glyph(kind: keyof typeof GLYPH): string {
  return `<svg class="glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${GLYPH[kind]}</svg>`;
}

/**
 * chooses what a question is shown with
 * @param line the question as it stands
 * @returns its mark while it is open, and its state once it is not
 */
function kindOf(line: AnswerLine): keyof typeof GLYPH {
  const disposition = dispositionOf(line);

  return disposition === "suggested" || disposition === "unanswered"
    ? line.mark
    : disposition;
}

/**
 * chooses the glyph a question is shown with
 * @param line the question as it stands
 * @returns the glyph as SVG
 */
export function glyphOf(line: AnswerLine): string {
  return glyph(kindOf(line));
}

/**
 * draws the shapes of a question's glyph alone, for a drawing that places them itself
 * @param line the question as it stands
 * @returns the shapes as SVG, on a square of 16
 */
export function shapeOf(line: AnswerLine): string {
  return GLYPH[kindOf(line)];
}

/**
 * names a question and says where it stands, for a link that shows only its code
 * @param line the question as it stands
 * @returns its code, its label and its state
 */
export function citedStanding(line: AnswerLine): string {
  return `${line.ref}: ${line.label}. ${standingOf(line)}`;
}

/**
 * says in a few words where a question stands, for its row and the index.
 * @param line the question as it stands
 * @returns the state and what it was settled on, or what the question needs
 */
export function standingOf(line: AnswerLine): string {
  const disposition = dispositionOf(line);
  if (disposition === "unneeded") return `Not needed: ${line.ruledOut}`;

  const settled = SETTLED_WORD[disposition];
  // a declared default is an answer nobody pressed, so it is named as one
  if (settled && !line.value) return `Default: ${line.recommended.join(", ")}`;
  if (settled) return `${settled}: ${shortAnswer(line.value)}`;
  if (line.response === "follow-up") return "Optional";
  if (line.mark === "follows")
    return `Recommended: ${shortAnswer(line.recommended.join(", "))}`;

  return MARK_WORD[line.mark];
}

/**
 * drops the position a scale's answer opens with, which a row has no room for
 * @param answer the answer as the reply prints it
 * @returns the answer's own wording
 */
export function shortAnswer(answer: string): string {
  return answer.replace(/^\d+ of \d+ — /, "");
}
