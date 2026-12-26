import type { Rich } from "./inline.ts";

// what a question rests on, apart from the answers it offers: its case, how it
// stands to its principle, what taking it back costs, and when it is asked.

/** how hard an answer is to take back, and what makes it so. */
export interface Undo {
  /** whether the answer can be taken back cheaply */
  how: "easy" | "hard";
  /** what taking it back involves, in one sentence */
  why: string;
}

/** the answer to an earlier question that another question depends on. */
export interface Dependency {
  /** the `id` of the question it depends on, which comes first on the board */
  question: string;
  /** one of that question's answers, by its `value` */
  answer: string;
}

/**
 * the fields every question the reader settles may carry.
 *
 * what it shows, its picture and its background, is made of blocks, so those
 * two are declared with the union they come from.
 */
export interface QuestionBasis {
  /** what the question is about, drawn under the ask and above the answers */
  case?: Rich;
  /**
   * marks a question its section's principle already settles.
   *
   * agreeing with the principle fills in the recommended answer, so a question
   * may follow only from a principle, only with a recommendation, and only
   * while the answer is easy to undo.
   */
  follows?: boolean;
  /** why the reader has to judge this one, for a question no principle settles */
  yourCall?: string;
  /** why the recommended answer is the recommended one */
  recommendation?: string;
  /** what taking the answer back costs; required wherever one is recommended */
  undo?: Undo;
  /** the question matters only if an earlier one has this answer */
  onlyIf?: Dependency;
  /** the question is not needed if an earlier one has this answer */
  unless?: Dependency;
  /**
   * the `id` of an earlier question to be answered first.
   *
   * agreeing with the principle leaves this one open until that one has an
   * answer, because the recommendation cannot be judged before it.
   */
  after?: string;
  /** why no picture would help, drawn on the board in its place */
  noPicture?: string;
}
