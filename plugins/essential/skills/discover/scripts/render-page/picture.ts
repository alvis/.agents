import { letterOf } from "./basis.ts";
import { renderGates } from "./comparison/gates.ts";
import { renderLifespans } from "./comparison/lifespans.ts";
import { renderRoutes } from "./comparison/routes.ts";
import { renderTimeBars } from "./comparison/time-bars.ts";
import { RenderError } from "./error.ts";
import { answersOf } from "./question.ts";
import { COMPARISONS } from "./types/picture.ts";

import type { AnswerKeys } from "./comparison/frame.ts";
import type { Block, Comparison, Picture } from "./types.ts";
import type { Question } from "./vocabulary.ts";

/** how a block the author brought is drawn. */
export type DrawBlock = (block: Block, path: string) => string;

/**
 * keys a question's answers the way its options are keyed.
 *
 * a scale already shows its ordinals, so its answers are found by number and
 * every other kind's by letter.
 * @param block the question
 * @param path JSON path of `block`, named verbatim by any refusal
 * @returns each answer against its key
 */
function answerKeys(block: Question, path: string): AnswerKeys {
  if (block.type !== "choice" && block.type !== "scale")
    throw new RenderError(
      `${path}.picture.type: compares the answers of a choice or a scale, and ${block.type} offers none to compare`,
    );

  return new Map(
    [...answersOf(block, path).keys()].map((value, index) => [
      value,
      block.type === "scale" ? String(index + 1) : letterOf(index),
    ]),
  );
}

/**
 * says whether a picture is one the renderer draws from data
 * @param picture the picture, its type already checked
 * @returns true for a comparison, false for a block the author brought
 */
function isComparison(picture: Picture): picture is Comparison {
  return COMPARISONS.some((type) => type === picture.type);
}

/**
 * draws the one picture that shows a question's answers against each other
 * @param block the question, whose picture has already been checked for type
 * @param path JSON path of `block`, named verbatim by any refusal
 * @param draw how a block the author brought is drawn
 * @returns the picture as HTML, or nothing for a question that carries none
 */
export function renderPicture(
  block: Question & { picture?: Picture },
  path: string,
  draw: DrawBlock,
): string {
  const { picture } = block;
  if (picture === undefined) return "";
  const at = `${path}.picture`;
  if (!isComparison(picture)) return draw(picture, at);

  const keys = answerKeys(block, path);
  switch (picture.type) {
    case "time-bars":
      return renderTimeBars(picture, at, keys);
    case "gates":
      return renderGates(picture, at, keys);
    case "lifespans":
      return renderLifespans(picture, at, keys);
    case "routes":
      return renderRoutes(picture, at, keys);
  }
}
