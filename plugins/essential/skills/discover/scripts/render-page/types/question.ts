/**
 * the blocks that ask the reader something.
 *
 * held apart from the rest of the union because they are the half of the
 * format with a contract behind it: each carries an `id` the store keys by, a
 * `ref` the reply cites, and a `response` that decides which half of the reply
 * it prints under. A block that only states something has none of those, and
 * reading the two sets together made it easy to add a question that looked
 * like one and was saved like nothing.
 */

import type {
  Choice,
  Observation,
  Option,
  QuizOption,
  ScalePoint,
} from "./answer.ts";
import type { QuestionBasis } from "./basis.ts";

/**
 * how the reply reads a question's answer.
 *
 * a decision is something the reader settles; a follow-up is something they may
 * ask for. The reply keeps them apart so an untouched optional question is
 * never reported as a refusal, nor an unasked follow-up as an instruction.
 */
export type Response = "decision" | "follow-up";

/** every question a section body can hold, whichever affordance it uses. */
export type QuestionBlock =
  | (SettledQuestion & QuestionBasis)
  | ObservationsBlock
  | QuizBlock;

/** the questions the reader settles, each able to carry what it rests on. */
type SettledQuestion =
  /**
   * a single-answer question; `id` names its radio group and must be unique.
   * The answer tagged `Recommended` is the board's, and `recommendation` says
   * why
   */
  | {
      type: "choice";
      response?: Response;
      id: string;
      /** the citation code drawn on its chip and beside it, e.g. `D4` */
      ref: string;
      label: string;
      ask: string;
      choices: Choice[];
    }
  /**
   * a yes/no or single-option question, answered by pressing Approve or
   * Change; `id` becomes the note textarea's document id
   */
  | {
      type: "decision";
      response?: Response;
      id: string;
      /** the citation code drawn on its chip and beside it, e.g. `D4` */
      ref: string;
      label: string;
      ask: string;
      placeholder?: string;
      /**
       * the words on the approve button, the change button, and the note the
       * change button reveals, each defaulting to Approve, Change, and What to
       * change; the answer and the reply print the same words
       */
      labels?: { approve?: string; change?: string; note?: string };
      /**
       * on a follow-up only: the button a reader gets by leaving the question
       * alone, which then asks for nothing
       */
      default?: "approve";
    }
  /** a free-text question; `id` becomes the textarea's document id */
  | {
      type: "note";
      response?: Response;
      id: string;
      /** the citation code drawn on its chip and beside it, e.g. `D4` */
      ref: string;
      label: string;
      ask: string;
      placeholder?: string;
      /** a button that answers with these words, such as `Nothing remains` */
      nothing?: string;
    }
  /**
   * a multi-select question; its answer is a set, joined by `", "`. A None
   * option is drawn after `options` unless they already hold one
   */
  | {
      type: "checklist";
      response?: Response;
      id: string;
      /** the citation code drawn on its chip and beside it, e.g. `D4` */
      ref: string;
      label: string;
      ask: string;
      options: Option[];
      /**
       * what a ticked and an unticked option each lead to, drawn beside every
       * option so the reader sees the effect of the list as they tick it
       */
      effect?: { heading: string; ticked: string; unticked: string };
    }
  /** an ordered scale; its answer carries the chosen ordinal position */
  | {
      type: "scale";
      response?: Response;
      id: string;
      /** the citation code drawn on its chip and beside it, e.g. `D4` */
      ref: string;
      label: string;
      ask: string;
      points: ScalePoint[];
    };

/**
 * numbered cards the reader ticks where one lands, each naming what was
 * seen, where, and what it costs
 */
export type ObservationsBlock = {
  type: "observations";
  response?: Response;
  id: string;
  /** the citation code drawn on its chip and beside it, e.g. `O2` */
  ref: string;
  label: string;
  ask: string;
  items: Observation[];
};

/**
 * a question with a right answer, asked of whoever is about to merge.
 *
 * it saves as a `choice` and reaches the reply like any other question; what
 * it adds is `correct`, which nothing in the answer store reads. Only the
 * `gate` block reads it: a wrong answer is never reported to the disposition
 * machinery as a disagreement, because the reader was not being asked what
 * they preferred.
 */
export type QuizBlock = {
  type: "quiz";
  response?: Response;
  id: string;
  /** the citation code drawn on its chip and beside it, e.g. `Q2` */
  ref: string;
  label: string;
  ask: string;
  /**
   * the id of the section that explains this, linked from a wrong answer.
   *
   * refused when the page holds no section by that name, because a
   * link-back that scrolls nowhere is worse than none: it tells a reader
   * who got the answer wrong that there is nothing more to read.
   */
  explains: string;
  options: QuizOption[];
};
