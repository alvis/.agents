import type { Card } from "./store.ts";

/**
 * what a question needs from the reader before anyone answers it.
 *
 * `call` is theirs to judge, `follows` is settled by agreeing with the
 * principle above it, `words` asks for something only they can write, and
 * `check` tests whether the board was read rather than asking for a decision.
 */
export type Mark = "call" | "follows" | "words" | "check";

/**
 * fills a reply template's markers with the blocks they stand for.
 *
 * each replacement is a function, not a string: a typed answer containing
 * `$&` or a backreference would otherwise be expanded by
 * `replaceAll` as a pattern and silently corrupt the reply the reader copies.
 * @param template the reply body, whose `{{name}}` markers mark the insertions
 * @param blocks each marker's name and the text it stands for
 * @returns the reply with every named marker replaced
 */
export function fillTemplate(
  template: string,
  blocks: Record<string, string>,
): string {
  return Object.entries(blocks).reduce(
    (filled, [name, block]) => filled.replaceAll(`{{${name}}}`, () => block),
    template,
  );
}

/** one note the reader wrote, as the reply carries it. */
export interface ReplyNote {
  /** the section the note belongs to */
  sectionLabel: string;
  /** the section's heading, named where it says more than the label */
  sectionTitle?: string;
  /** the question or card the passage sits in, where there is one */
  card?: Card;
  /** the passage it is about, or null for a whole-section note */
  quote: string | null;
  /** what the note says */
  note: string;
}

/**
 * fills a reply template and guarantees the reader's own words reach it.
 *
 * where the author placed `{{notes}}` the notes go there, which is the whole
 * point of an author-controlled template. Where they did not, the notes are
 * appended rather than dropped: the summary above already tells the recipient
 * how many notes the reply carries, and a template that forgot the marker
 * would otherwise announce notes that are nowhere in the message.
 * @param template the reply body the author wrote
 * @param parts the summary, the answers, and every note the reader holds
 * @returns the filled reply
 */
export function fillReply(
  template: string,
  parts: { summary: string; answers: string; notes: ReplyNote[] },
): string {
  const notes = formatNotes(parts.notes);
  const filled = fillTemplate(template, {
    summary: parts.summary,
    answers: parts.answers,
    notes,
  });

  return parts.notes.length && !template.includes("{{notes}}")
    ? `${filled}\n\n## Notes\n\n${notes}`
    : filled;
}

/**
 * how the reply treats a question's answer.
 *
 * a decision is something the reader settles; a follow-up is something they may
 * ask for. Collapsing the two is what makes a reply read as though an untouched
 * optional question were a refusal, or an unasked follow-up an instruction.
 */
export type Response = "decision" | "follow-up";

/** one question's label and the answer it currently carries. */
export interface AnswerLine {
  /**
   * the citation code drawn beside the question.
   *
   * it rides on the answer rather than being looked up beside it, because
   * every place that prints an answer — the drawer row, the copied reply —
   * has to print the same code, and one of them fetching it separately is how
   * they drift apart.
   */
  ref: string;
  /** the question's label, as the drawer lists it */
  label: string;
  /** the answer, or the empty string when the question is unanswered */
  value: string;
  /** whether the reply reads the answer as a decision or a follow-up */
  response: Response;
  /** the answers the page marked as recommended, empty where it marked none */
  recommended: string[];
  /** whether the reader answered it themselves, as against a restore */
  touched: boolean;
  /**
   * whether its recommendation is what the reader gets by leaving it alone.
   *
   * such a question is never outstanding: untouched, it already says what the
   * reader would have pressed, so no count or bulk press treats it as open.
   */
  defaults: boolean;
  /** what the question needs from the reader while it is open */
  mark: Mark;
  /** the id of the section that asks it, which is its principle where it has one */
  section: string;
  /**
   * the earlier answer that makes this question unnecessary, such as
   * `C1 is Complete in request`, or empty while the question still matters.
   */
  ruledOut: string;
}

/** the words a decision's two buttons carry, and so the words its answer prints. */
export interface VerdictWords {
  /** the approve button's text */
  approve: string;
  /** the change button's text */
  change: string;
}

/**
 * the words a decision carries when its board names none.
 *
 * held here rather than beside the renderer because the runtime prints them
 * too, and a board that relabels one button must still fall back to the same
 * word for the other on both sides of the page.
 */
export const VERDICT_WORDS: VerdictWords = { approve: "Approve", change: "Change" };

/**
 * the answers saying the reader wants none of what was offered
 *
 * held here for the reason the verdict words are: the renderer adds the option,
 * and the runtime has to know it again both when a box is ticked and when the
 * reply is filed
 */
export const NONE = /^none( of (these|them|the above))?$/i;

/**
 * reads the answer a decision question carries.
 *
 * the note is prompted, not required, so a bare Change still counts as an
 * answer; unmarked is the empty string, exactly like a radio group with
 * nothing checked, so no verdict state is stored anywhere but the buttons.
 * @param verdict the pressed verdict, or the empty string when unmarked
 * @param note the change note, which only a `change` verdict carries
 * @param words the text on the two buttons, so the reply repeats what the
 *   reader pressed rather than the verdict it is stored as
 * @returns the answer as it reaches the reply
 */
export function decisionAnswer(
  verdict: string,
  note: string,
  words: VerdictWords = VERDICT_WORDS,
): string {
  if (!verdict) return "";
  if (verdict !== "change") return words.approve;

  const asked = note.trim();

  return asked ? `${noted(words.change)}${asked}` : words.change;
}

/**
 * writes a verdict the way it opens an answer that carries a note
 * @param verdict the words on the button
 * @returns the words with what sets the note apart from them
 */
export function noted(verdict: string): string {
  return `${verdict} — `;
}

/**
 * counts how many of the answers are still empty
 * @param lines every question's label and answer
 * @returns the number of unanswered questions, leaving out any question whose
 *   default already answers it or that an earlier answer made unnecessary
 */
export function countUnanswered(lines: AnswerLine[]): number {
  return lines.filter(
    ({ value, defaults, ruledOut }) => !value && !defaults && !ruledOut,
  ).length;
}

/**
 * names a card as the page cites it
 * @param card the card to name
 * @param card.ref its citation code, where it carries one
 * @param card.label its own label
 * @returns its ref and label, or its label alone where it carries no ref
 */
export function cardName(card: Card): string {
  return card.ref ? `${card.ref} · ${card.label}` : card.label;
}

/**
 * renders the notes block a reply carries.
 *
 * the quote is what makes a note answerable by whoever reads the reply — a
 * note without the passage it is about arrives as an opinion with no subject,
 * so the two travel together or not at all. The reply is read away from the
 * page, so each note also says where it sits: the section, its heading, and
 * the question or card holding the passage.
 * @param rows every note the reader holds, in section order
 * @returns the block, or a plain marker when the reader noted nothing
 */
export function formatNotes(rows: ReplyNote[]): string {
  if (!rows.length) return "(no notes)";

  return rows
    .map(({ sectionLabel, sectionTitle, card, quote, note }) => {
      const said = note.trim() || "(highlighted, no note)";
      const where = [
        sectionLabel,
        sectionTitle && sectionTitle !== sectionLabel ? sectionTitle : "",
        card ? cardName(card) : "",
      ].filter(Boolean);
      const head = `- ${where.join(" › ")}: ${said}`;

      return quote === null ? head : `${head}\n  > ${quote}`;
    })
    .join("\n");
}
