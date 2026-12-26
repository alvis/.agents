import { NONE } from "./reply.ts";

import type { ProbeOrder } from "./probe.ts";
import type { AnswerLine } from "./reply.ts";

/**
 * where an answer stands against what the page recommended.
 *
 * this is the distinction the legacy page made and the renderer lost: a reply
 * that lists every answer flat cannot tell its reader whether a suggestion was
 * agreed with, argued with, or never looked at, and those three are the whole
 * reason a decision board is sent out.
 */
export type Disposition =
  | "confirmed"
  | "changed"
  | "answered"
  | "suggested"
  | "unanswered"
  | "unneeded";

/**
 * decides how an answer stands against the page's recommendation
 * @param line one question's label, answer, and what the page recommended
 * @returns the answer's disposition
 */
export function dispositionOf(line: AnswerLine): Disposition {
  // whatever it holds, a question an earlier answer ruled out decides nothing
  if (line.ruledOut) return "unneeded";

  // an untouched question is unresolved however the controls happen to sit: a
  // restored page and a page the reader has never scrolled to look identical.
  // A declared default is the exception, because it is itself the answer
  if (!line.touched || !line.value) {
    if (line.defaults) return "confirmed";

    return line.recommended.length ? "suggested" : "unanswered";
  }

  if (!line.recommended.length) return "answered";

  return line.recommended.includes(line.value) ? "confirmed" : "changed";
}

/** the heading each disposition of a decision is collected under, in print order. */
const DECISION_HEADING: Record<Disposition, string> = {
  changed: "Changed",
  confirmed: "Confirmed",
  answered: "Answered",
  suggested: "Not yet marked",
  unanswered: "Not yet marked",
  unneeded: "Not needed",
};

/** the follow-up headings, in the order they print. */
const FOLLOW_UP_HEADINGS = ["Requested", "Not requested", "Not yet requested"];

/**
 * names the heading a follow-up is collected under.
 *
 * a follow-up with a default recommends needing nothing more, so agreeing with
 * it, or leaving it alone, requests nothing, and neither does answering None;
 * any other recommendation agreed with is still a request.
 * @param line the follow-up
 * @param disposition where its answer stands
 * @returns the heading
 */
function followUpHeading(line: AnswerLine, disposition: Disposition): string {
  if (disposition === "suggested" || disposition === "unanswered")
    return "Not yet requested";
  if (disposition === "unneeded") return "Not requested";
  if (NONE.test(line.value)) return "Not requested";
  if (disposition === "changed" || disposition === "answered") return "Requested";

  return line.defaults ? "Not requested" : "Requested";
}

/**
 * writes one answered question's line
 * @param line the question
 * @param disposition where its answer stands
 * @returns the line, with the recommendation it went against where a decision
 *   went against one; a follow-up asking for more went against nothing
 */
function answered(line: AnswerLine, disposition: Disposition): string {
  const against =
    disposition === "changed" && !line.defaults
      ? ` _(recommended: ${line.recommended.join(", ")})_`
      : "";

  return `- **${line.ref} · ${line.label}:** ${line.value}${against}`;
}

/**
 * names the answer a follow-up gives by standing at its default
 * @param line the follow-up, approved or left alone
 * @returns the default, marked as one rather than as the reader's own words
 */
export function defaultAnswer(line: AnswerLine): string {
  return `${line.recommended.join(", ")} (default)`;
}

/**
 * writes one unresolved question's line
 * @param line the question
 * @returns the line, naming the suggestion nobody has agreed to yet
 */
function unresolved(line: AnswerLine): string {
  const suggestion = line.recommended.length
    ? `recommended ${line.recommended.join(", ")}; not yet confirmed`
    : "unanswered";

  return `- **${line.ref} · ${line.label}:** ${suggestion}`;
}

/**
 * writes one question's line in the form its disposition calls for
 * @param line the question
 * @param disposition where its answer stands
 * @returns the line
 */
function lineOf(line: AnswerLine, disposition: Disposition): string {
  if (disposition === "unneeded")
    return `- **${line.ref} · ${line.label}:** not needed, because ${line.ruledOut}`;

  // a follow-up at its default names the default rather than an unmet suggestion
  if (line.defaults && disposition === "confirmed")
    return `- **${line.ref} · ${line.label}:** ${defaultAnswer(line)}`;

  return disposition === "suggested" || disposition === "unanswered"
    ? unresolved(line)
    : answered(line, disposition);
}

/**
 * groups a set of questions under their disposition headings
 * @param lines the questions in this section, in reading order
 * @param headingOf the heading a question prints under
 * @param headings every heading, in the order they print
 * @param empty what to print when the section holds nothing
 * @returns the section's body
 */
function group(
  lines: AnswerLine[],
  headingOf: (line: AnswerLine, disposition: Disposition) => string,
  headings: string[],
  empty: string,
): string {
  const marked = lines.map(
    (line) => [line, dispositionOf(line)] as [AnswerLine, Disposition],
  );
  const out: string[] = [];

  for (const heading of headings) {
    const held = marked.filter(
      ([line, disposition]) => headingOf(line, disposition) === heading,
    );
    if (!held.length) continue;

    out.push(
      `### ${heading}`,
      ...held.map(([line, disposition]) => lineOf(line, disposition)),
      "",
    );
  }

  return out.length ? out.join("\n").trimEnd() : empty;
}

/** where the reader stands on one principle, as the reply prints it. */
export interface PrincipleLine {
  /** the id of the section that states it */
  section: string;
  /** the principle itself, or the heading over questions no principle covers */
  title: string;
  /** the principle's number, absent for the questions no principle covers */
  number?: number;
  /** whether the reader took a side */
  stance: "agree" | "disagree" | "";
  /** why they disagree, in their own words */
  reason: string;
  /** the answer they gave that the principle argues against, once they have agreed with it */
  conflict?: string;
}

/** what the reply says about each stance. */
const STANCE_WORD = {
  agree: "AGREED",
  disagree: "DISAGREED",
  "": "not marked",
} as const;

/**
 * the sentence that keeps an untouched recommendation from being acted on.
 *
 * the reply is read by whoever builds the thing, and a recommendation printed
 * beside a blank answer reads as a default to anyone who was not told otherwise.
 */
const OPEN_IS_A_QUESTION =
  "Anything marked OPEN is a question, not a default: ask before relying on it.";

/**
 * writes one question's line under its principle, its state in words
 * @param line the question
 * @returns the line
 */
function underPrinciple(line: AnswerLine): string {
  const disposition = dispositionOf(line);
  const recommended = line.recommended.join(", ");
  const open = recommended ? `OPEN (the board recommends ${recommended})` : "OPEN";
  const said: Record<Disposition, string> = {
    confirmed: line.value ? `${line.value} (confirmed)` : defaultAnswer(line),
    changed: `${line.value} (changed; the board recommended ${recommended})`,
    answered: line.value,
    suggested: open,
    unanswered: open,
    unneeded: `not needed, because ${line.ruledOut}`,
  };

  return `- **${line.ref} · ${line.label}:** ${said[disposition]}`;
}

/**
 * groups the decisions under the principle each belongs to.
 *
 * the reader answered principle by principle, so the reply reads the same way:
 * whether they agreed, why not where they did not, and what that left settled.
 * @param lines every decision, in reading order
 * @param principles every principle, then any section no principle covers
 * @returns the section's body
 */
function groupByPrinciple(
  lines: AnswerLine[],
  principles: PrincipleLine[],
): string {
  const out = principles.flatMap(({ section, title, number, stance, reason, conflict }) => {
    const held = lines.filter((line) => line.section === section);
    if (!held.length && number === undefined) return [];

    return [
      number === undefined
        ? `### ${title}`
        : `### Principle ${number}, ${STANCE_WORD[stance]}: ${title}`,
      ...(stance === "disagree" && reason.trim() ? [`Reason: ${reason.trim()}`] : []),
      ...(conflict
        ? [`Conflict: they agreed, but ${conflict}, which this principle argues against. Ask which one holds.`]
        : []),
      ...held.map(underPrinciple),
      "",
    ];
  });
  const open = lines.some((line) =>
    ["suggested", "unanswered"].includes(dispositionOf(line)),
  );

  return [...out, ...(open ? [OPEN_IS_A_QUESTION] : [])].join("\n").trimEnd();
}

/**
 * renders the answers block, grouped by where each answer stands, or by
 * principle on a board that states any.
 *
 * a section is omitted entirely when the page asks nothing of that kind, so a
 * board with no follow-ups never sends a reply promising follow-ups; a section
 * the page does ask for is always present, because an absent heading and an
 * empty one say different things to whoever reads the reply.
 * @param lines every question's label, answer, and recommendation
 * @param probes where every ordering probe stands
 * @param principles every principle and the reader's side on it, empty on a
 *   board that states none
 * @returns the block, or a plain marker when the page asks nothing at all
 */
export function formatAnswers(
  lines: AnswerLine[],
  probes: ProbeOrder[] = [],
  principles: PrincipleLine[] = [],
): string {
  const decisions = lines.filter(({ response }) => response !== "follow-up");
  const followUps = lines.filter(({ response }) => response === "follow-up");
  const out: string[] = [];

  if (decisions.length)
    out.push(
      "## Decisions",
      "",
      principles.length
        ? groupByPrinciple(decisions, principles)
        : group(
            decisions,
            (_, disposition) => DECISION_HEADING[disposition],
            [...new Set(Object.values(DECISION_HEADING))],
            "- No decision has been marked yet.",
          ),
    );

  if (followUps.length)
    out.push(
      ...(out.length ? [""] : []),
      "## Follow-ups",
      "",
      group(
        followUps,
        followUpHeading,
        FOLLOW_UP_HEADINGS,
        "- No follow-up has been requested yet.",
      ),
    );

  // only the orderings the reader changed: a list left exactly as the page drew
  // it is the page's own proposal read back, not a ranking anybody made
  const moved = probes.filter(({ moved: changed }) => changed);
  if (moved.length)
    out.push(
      ...(out.length ? [""] : []),
      "## Orderings",
      "",
      ...moved.map(({ label, order }) => `- **${label}:** ${order.join(" → ")}`),
    );

  return out.length ? out.join("\n") : "(no questions)";
}

/**
 * counts each disposition among a set of questions
 * @param lines the questions to count
 * @returns how many fell into each disposition
 */
function tally(lines: AnswerLine[]): Record<Disposition, number> {
  const counts: Record<Disposition, number> = {
    confirmed: 0,
    changed: 0,
    answered: 0,
    suggested: 0,
    unanswered: 0,
    unneeded: 0,
  };
  for (const line of lines) counts[dispositionOf(line)] += 1;

  return counts;
}

/**
 * writes a count with its noun, pluralised
 * @param count how many
 * @param noun the singular noun
 * @returns the phrase, such as `1 note` or `4 notes`
 */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * writes one paragraph saying where the reply stands.
 *
 * the reply is long by the time a reader has worked through a board, and its
 * recipient reads the first paragraph whatever else they skip. This is the
 * sentence that tells them, before any list, whether anything was decided.
 * @param lines every question's label, answer, and recommendation
 * @param notes how many notes the reader left
 * @param reordered how many orderings the reader changed
 * @param principles every principle and the reader's side on it
 * @returns the paragraph
 */
export function summarise(
  lines: AnswerLine[],
  notes: number,
  reordered = 0,
  principles: PrincipleLine[] = [],
): string {
  const stated = principles.filter(({ number }) => number !== undefined);
  const sided = (side: PrincipleLine["stance"]): number =>
    stated.filter(({ stance }) => stance === side).length;
  // a reply that opens by listing nothing is worse than one that opens by
  // saying plainly that nothing has been decided; the body below still lists
  // every unmarked question, so the counts are not lost by saying so
  const settled = lines.some(
    (line) =>
      !["suggested", "unanswered", "unneeded"].includes(dispositionOf(line)),
  );
  if (!settled && !notes && !reordered && sided("") === stated.length)
    return "Nothing on this board has been answered or noted yet.";

  const decisions = lines.filter(({ response }) => response !== "follow-up");
  const followUps = lines.filter(({ response }) => response === "follow-up");
  const counts = tally(decisions);
  const said: string[] = [];

  if (sided("") < stated.length) {
    const parts = [
      sided("agree") && `${sided("agree")} agreed`,
      sided("disagree") && `${sided("disagree")} disagreed`,
      sided("") && `${sided("")} left open`,
    ].filter(Boolean);
    said.push(`${plural(stated.length, "principle")} — ${parts.join(", ")}`);
  }

  if (decisions.length) {
    const parts = [
      counts.confirmed && `${counts.confirmed} confirmed`,
      counts.changed && `${counts.changed} changed`,
      counts.answered && `${counts.answered} answered`,
      counts.suggested + counts.unanswered &&
        `${counts.suggested + counts.unanswered} still unmarked`,
      counts.unneeded && `${counts.unneeded} not needed`,
    ].filter(Boolean);
    said.push(`${plural(decisions.length, "decision")} — ${parts.join(", ")}`);
  }

  if (followUps.length) {
    const requested = followUps.filter(
      (line) => followUpHeading(line, dispositionOf(line)) === "Requested",
    ).length;
    said.push(`${plural(followUps.length, "follow-up")}, ${requested} requested`);
  }

  said.push(notes ? plural(notes, "note") : "no notes");
  if (reordered) said.push(`${plural(reordered, "ordering")} changed`);

  return `This reply carries ${said.slice(0, -1).join("; ")}${said.length > 1 ? "; and " : ""}${said.at(-1)}.`;
}
