import { attributeOf } from "./attribute.ts";

/**
 * works out which questions an earlier answer has made unnecessary.
 *
 * a question rests on at most one other, and only on one before it, so a walk
 * back along those links always ends. A question that needs an answer from
 * one nobody has to give is not needed either, for the same reason: the first
 * answer to rule anything out is the one the reader is told about. One that
 * matters unless such a question is answered still matters, because that
 * answer is never coming.
 * @param fields every question on the page, in reading order
 * @param answers each question's answer as the reply prints it, empty while
 *   it is open
 * @returns why each question is not needed, empty for one that still is
 */
export function ruledOutBy(fields: HTMLElement[], answers: string[]): string[] {
  const place = new Map(
    fields.map((field, index) => [attributeOf(field, "data-question-id"), index]),
  );
  const reasons: string[] = [];

  // in reading order, so a cause is always settled before what rests on it
  for (const field of fields) {
    const { dependsMode, dependsAnswer } = field.dataset;
    const cause = place.get(attributeOf(field, "data-depends-on"));
    if (cause === undefined) {
      reasons.push("");
      continue;
    }

    const only = dependsMode === "only";
    const inherited = reasons[cause];
    if (inherited) {
      reasons.push(only ? inherited : "");
      continue;
    }

    const answer = answers[cause];
    // an open cause rules nothing out: the reader may still give either answer
    const met = !answer || (answer === dependsAnswer) === only;
    reasons.push(met ? "" : attributeOf(field, "data-depends-reason"));
  }

  return reasons;
}
