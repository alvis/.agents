import { RenderError } from "./error.ts";
import { answersOf, labelsOf, recommendedOf, responseOf } from "./question.ts";
import { questionsIn } from "./reply.ts";
import { OPTION_KEYS } from "./runtime/option-key.ts";
import { COMPARISONS, DRAWINGS } from "./types/picture.ts";
import { walkBlocks } from "./walk.ts";
import {
  optionalString,
  requireFilledArray,
  requireObject,
  requireOneOf,
  requireString,
} from "./validate.ts";

import type { PlacedQuestion } from "./reply.ts";
import type { Block, Dependency, PageData, Section, Undo } from "./types.ts";
import type { Question } from "./vocabulary.ts";

/**
 * how many questions a board may ask before it has to state principles.
 *
 * people hold about four separate things in mind at once, so a fifth question
 * is the first one a reader has to place against the others from memory. It is
 * a rule of thumb rather than a measurement of these boards.
 */
export const PRINCIPLES_FROM = 5;

/** one question against the section that asks it. */
export interface AskedQuestion extends PlacedQuestion {
  /** the section that holds it */
  section: Section;
}

/** what a board asks, read from its data before any of it is drawn. */
export interface AskedBoard {
  /** every question by its id, in reading order */
  questions: Map<string, AskedQuestion>;
  /** the sections that state a principle, in reading order */
  principles: Section[];
  /** whether the board asks enough to be drawn beside an index */
  indexed: boolean;
}

/**
 * says whether a question is one the reader has to settle.
 *
 * a follow-up may be left alone and a quiz checks the reading rather than
 * asking for a decision, so neither is something to hold in mind.
 * @param placed the question
 * @returns whether it counts towards `PRINCIPLES_FROM`
 */
function isSettled({ block }: PlacedQuestion): boolean {
  return block.type !== "quiz" && block.response !== "follow-up";
}

/**
 * reads what a board asks, tolerating anything its own checks will refuse.
 * @param data the board's data
 * @returns its questions, its principles, and whether it is indexed
 */
export function readAsked(data: PageData): AskedBoard {
  const sections: (Section | null)[] = Array.isArray(data.sections)
    ? data.sections
    : [];
  const asked = sections.flatMap((section, index) =>
    section
      ? questionsIn(section.blocks, `sections[${index}].blocks`).map(
          (placed) => ({ ...placed, section }),
        )
      : [],
  );

  return {
    questions: new Map(asked.map((placed) => [placed.block.id, placed])),
    principles: sections.filter(
      (section): section is Section => section?.principle !== undefined,
    ),
    indexed: asked.filter(isSettled).length >= PRINCIPLES_FROM,
  };
}

/**
 * names a choice's option the way the page letters it
 * @param index the option's zero-based place
 * @returns its letter, or nothing past the last one there is
 */
export function letterOf(index: number): string {
  return (OPTION_KEYS[index] ?? "").toUpperCase();
}

/**
 * refuses a board that asks too much without a principle to group it by
 * @param board what the board asks
 */
export function requirePrinciples(board: AskedBoard): void {
  if (!board.indexed || board.principles.length) return;

  const count = [...board.questions.values()].filter(isSettled).length;
  throw new RenderError(
    `sections: this board asks ${count} questions and states no principle; from ${PRINCIPLES_FROM} questions a reader cannot hold them all in mind, so give at least one section a "principle" that its questions follow from`,
  );
}

/**
 * refuses a principle that settles nothing the reader is asked
 * @param section the section stating the principle
 * @param at JSON path of `section`
 * @param board what the board asks
 */
export function requireBearing(
  section: Section,
  at: string,
  board: AskedBoard,
): void {
  const bears = [...board.questions.values()].some(
    (placed) => placed.section === section && isSettled(placed),
  );
  if (!bears)
    throw new RenderError(
      `${at}.blocks: a principle holds the questions it bears on, and this one holds none the reader has to settle`,
    );
}

/** the answers a principle argues against, as the page cites them. */
export interface Opposed {
  /** the question's id */
  id: string;
  /** the question's citation code */
  ref: string;
  /** each answer, with where the reader finds it among the others */
  options: { place: string; value: string }[];
  /** each answer the way the reply prints it */
  answers: string[];
}

/**
 * lists the answers a principle may argue against, the way the page cites them.
 *
 * a decision's two buttons wear no letter or number, so their words are enough
 * to find them. A checklist and a free answer have no single answer a principle
 * could rule out.
 * @param held the question, where the board asks it
 * @returns each answer's wording against its place, empty where there are none
 */
function answersToOppose(held: AskedQuestion | undefined): Map<string, string> {
  if (held?.block.type === "decision") {
    const { approve, change } = labelsOf(held.block, held.path);

    return new Map([[approve, ""], [change, ""]]);
  }
  if (held?.block.type !== "choice" && held?.block.type !== "scale")
    return new Map();
  const { type } = held.block;

  return new Map(
    [...answersOf(held.block, held.path).keys()].map((value, index) => [
      value,
      type === "choice" ? `option ${letterOf(index)}` : `position ${index + 1}`,
    ]),
  );
}

/**
 * reads the answers a principle argues against, refusing one the board never offers
 * @param section the section stating the principle
 * @param at JSON path of `section`
 * @param board what the board asks
 * @returns the question and its opposed answers
 */
export function opposedBy(
  section: Section,
  at: string,
  board: AskedBoard,
): Opposed {
  const path = `${at}.principle.against`;
  const { against: named } = requireObject<{ against: unknown }>(
    section.principle,
    `${at}.principle`,
  );
  const against = requireObject<{ question: unknown; options: unknown }>(
    named,
    path,
  );
  const id = requireString(against.question, `${path}.question`);
  const held = board.questions.get(id);
  const answers = answersToOppose(held);
  if (!held || !answers.size)
    throw new RenderError(
      `${path}.question: ${JSON.stringify(id)} is not a choice, scale or decision on this board; a principle that no answer here contradicts settles nothing`,
    );

  const options = requireFilledArray<string>(
    against.options,
    `${path}.options`,
  ).map((option, index) => {
    const value = requireOneOf(
      option,
      [...answers.keys()],
      `${path}.options[${index}]`,
    );

    return { place: answers.get(value)!, value };
  });
  const printed = answersOf(held.block, held.path);

  return {
    id,
    ref: held.block.ref,
    options,
    answers: options.map(({ value }) => printed.get(value) ?? value),
  };
}

/** a dependency once its question and its answer are both found. */
export interface ResolvedDependency {
  /** whether the question matters only with the answer, or only without it */
  mode: "only" | "unless";
  /** the id of the question it rests on */
  id: string;
  /** that question's citation code */
  ref: string;
  /** the answer as the author named it */
  value: string;
  /** the answer as the reply records it */
  answer: string;
}

/**
 * finds a question another one names, refusing any that does not come first.
 *
 * reading order is what keeps the board free of circles, and what lets a
 * reader meet the answer a question rests on before the question.
 * @param id the id the author named
 * @param path JSON path of the reference, named verbatim by any refusal
 * @param own the id of the question that refers
 * @param board what the board asks
 * @returns the earlier question
 */
function earlier(
  id: unknown,
  path: string,
  own: string,
  board: AskedBoard,
): AskedQuestion {
  const named = requireString(id, path);
  const order = [...board.questions.keys()];
  const found = board.questions.get(named);
  if (!found || order.indexOf(named) >= order.indexOf(own))
    throw new RenderError(
      `${path}: ${JSON.stringify(named)} names no question that comes before this one`,
    );

  return found;
}

/**
 * reads the answer a question depends on
 * @param block the question
 * @param path JSON path of `block`
 * @param board what the board asks
 * @returns the dependency, or undefined where the question always matters
 */
function dependencyOf(
  block: Exclude<Question, { type: "quiz" | "observations" }>,
  path: string,
  board: AskedBoard,
): ResolvedDependency | undefined {
  const { onlyIf, unless } = block;
  if (onlyIf !== undefined && unless !== undefined)
    throw new RenderError(
      `${path}: carries both onlyIf and unless; a question depends on one earlier answer, so keep the one that says it more plainly`,
    );
  const held = onlyIf ?? unless;
  if (held === undefined) return undefined;

  const at = `${path}.${onlyIf === undefined ? "unless" : "onlyIf"}`;
  const { question, answer } = requireObject<Dependency>(held, at);
  const found = earlier(question, `${at}.question`, block.id, board);
  const answers = answersOf(found.block, found.path);
  const value = requireOneOf(answer, [...answers.keys()], `${at}.answer`);

  return {
    mode: onlyIf === undefined ? "unless" : "only",
    id: found.block.id,
    ref: found.block.ref,
    value,
    answer: answers.get(value)!,
  };
}

/** what a question rests on, once every part of it has been checked. */
export interface CheckedBasis {
  /** what taking the answer back costs, where the author said */
  undo?: Undo;
  /** the question to be answered first, where there is one */
  after?: { id: string; ref: string };
  /** the earlier answer that decides whether the question matters */
  dependency?: ResolvedDependency;
}

/**
 * says why a question may not follow from a principle.
 *
 * agreeing with a principle fills in every question marked as following from
 * it, so the mark is only accepted where being wrong is cheap: under a
 * principle, with an answer recommended, and with that answer easy to undo.
 * @param block the question, marked as following
 * @param path JSON path of `block`
 * @param board what the board asks
 * @returns the reason, or nothing where the mark is sound
 */
function followComplaint(
  block: Exclude<Question, { type: "quiz" | "observations" }>,
  path: string,
  board: AskedBoard,
): string {
  const principle = board.questions.get(block.id)?.section.principle;
  if (!principle) return "its section states no principle for it to follow from";
  if (responseOf(block, path) === "follow-up")
    return "a follow-up asks for something extra, which no principle settles";
  const recommended = recommendedOf(block, path);
  if (!recommended.length)
    return "it recommends no answer for agreeing to fill in";
  if (recommended.length > 1)
    return "it recommends more than one answer, and agreeing can fill in only one";
  // an answer is argued against by its value, and a scale prints a longer one
  const opposed = [principle.against?.options].flat().map((value) =>
    answersOf(block, path).get(value as string),
  );
  if (principle.against?.question === block.id && opposed.includes(recommended[0]))
    return "the principle argues against the answer it recommends";
  if (block.undo?.how !== "easy")
    return "its answer is hard to undo, so the reader has to give it themselves";

  return block.yourCall === undefined
    ? ""
    : "it also says why it is the reader's call";
}

/**
 * reads what a question rests on, refusing marks that would mislead a reader
 * @param block the question
 * @param path JSON path of `block`, named verbatim by any refusal
 * @param board what the board asks
 * @returns the parts the card draws
 */
export function checkBasis(
  block: Question,
  path: string,
  board: AskedBoard,
): CheckedBasis {
  if (block.type === "quiz" || block.type === "observations") return {};

  const { undo } = block;
  if (undo !== undefined) {
    requireObject<Undo>(undo, `${path}.undo`);
    requireOneOf(undo.how, ["easy", "hard"] as const, `${path}.undo.how`);
    requireString(undo.why, `${path}.undo.why`);
  } else if (
    recommendedOf(block, path).length &&
    responseOf(block, path) === "decision"
  )
    throw new RenderError(
      `${path}.undo: ${block.ref} recommends an answer without saying what taking it back costs; state "easy" or "hard" and why`,
    );

  const complaint = block.follows ? followComplaint(block, path, board) : "";
  if (complaint)
    throw new RenderError(
      `${path}.follows: ${block.ref} cannot follow from a principle because ${complaint}`,
    );

  const after =
    block.after === undefined
      ? undefined
      : earlier(block.after, `${path}.after`, block.id, board).block;

  return {
    undo,
    after: after && { id: after.id, ref: after.ref },
    dependency: dependencyOf(block, path, board),
  };
}

/**
 * says whether blocks draw anything, however deep they hold it
 * @param blocks the blocks
 * @param at JSON path of `blocks`
 * @returns whether a drawing is among them
 */
function drawsSomething(blocks: Block[] | undefined, at: string): boolean {
  return walkBlocks(blocks, at).some(
    ({ block }) =>
      block?.type !== "variants" && DRAWINGS.some((type) => type === block?.type),
  );
}

/** the citation code a decision explainer gives an ADR: `ADR-7`, or `A100` where the chip runs out of room. */
const ADR_REF = /^A(?:DR-\d+|\d{3,})$/;

/**
 * refuses a decision explainer that explains an ADR without a drawing of its own.
 *
 * whoever agrees to an ADR agrees to what it changes, so each one is shown in
 * its own section rather than left to prose or to another record's drawing.
 * @param data the board's data
 */
export function requireAdrDrawings(data: PageData): void {
  if (data.kind !== "decision-explainer") return;

  for (const [index, { blocks }] of data.sections.entries()) {
    const at = `sections[${index}].blocks`;
    const adrs = questionsIn(blocks, at)
      .map(({ block }) => block.ref)
      .filter((ref) => ADR_REF.test(ref));
    if (adrs.length > 1)
      throw new RenderError(
        `${at}: ${adrs.join(", ")} share a section; give each its own, because each needs its own drawing`,
      );
    if (adrs.length && !drawsSomething(blocks, at))
      throw new RenderError(
        `${at}: ${adrs[0]} is explained without a drawing; add one of ${DRAWINGS.join(", ")} to its section, because a table, a tree or prose is not one`,
      );
  }
}

/**
 * refuses blocks inside a question that ask a question of their own.
 *
 * a card reads its answer from every control it holds, so one question inside
 * another would answer for both.
 * @param blocks the blocks
 * @param at JSON path of `blocks`
 */
export function requireNoQuestion(blocks: Block[], at: string): void {
  const [held] = questionsIn(blocks, at);
  if (held)
    throw new RenderError(
      `${held.path}: ${held.block.ref} is asked inside another question, which would mix their answers; place it after that question instead`,
    );
}

/**
 * refuses a comparison of described answers that shows the reader nothing.
 *
 * prose describes each answer alone and leaves the comparing to the reader, so
 * a question whose answers need describing also needs one picture of them side
 * by side, or a written reason why no picture would help.
 * @param block the question
 * @param path JSON path of `block`, named verbatim by any refusal
 */
export function requirePicture(block: Question, path: string): void {
  if (block.type === "quiz" || block.type === "observations") return;

  const reason = optionalString(block.noPicture, `${path}.noPicture`);
  if (block.picture !== undefined) {
    if (reason !== undefined)
      throw new RenderError(
        `${path}: carries both a picture and a reason for having none`,
      );
    requireOneOf(
      requireObject<{ type: unknown }>(block.picture, `${path}.picture`).type,
      [...COMPARISONS, ...DRAWINGS],
      `${path}.picture.type`,
    );
    const { picture } = block;
    if (picture.type === "variants")
      for (const [index, item] of (picture.items ?? []).entries()) {
        const at = `${path}.picture.items[${index}]`;
        if (!drawsSomething(item?.blocks, `${at}.blocks`))
          throw new RenderError(
            `${at}: draws nothing; panels of words or tables leave the comparing to the reader, so give each panel a drawing, or use a comparison picture`,
          );
        requireNoQuestion(item.blocks, `${at}.blocks`);
      }

    return;
  }
  if (reason !== undefined || block.type !== "choice") return;

  if (block.choices.some(({ summary, pros, cons }) => summary ?? pros ?? cons))
    throw new RenderError(
      `${path}: choice ${block.ref} describes its answers but shows no picture of them side by side; add a "picture", or say in "noPicture" why one would not help`,
    );
}
