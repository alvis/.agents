import { comparisonFrame, keyChip, keyOf } from "./frame.ts";
import { escapeHtml } from "../escape.ts";
import {
  optionalString,
  requireArray,
  requireFilledArray,
  requireObject,
  requireString,
} from "../validate.ts";

import type { Gates } from "../types/picture.ts";
import type { AnswerKeys } from "./frame.ts";

/**
 * the two outcomes, each a picture and a word.
 *
 * an arrow that meets a closed gate against one that passes an open gap: the
 * shapes differ before the colours do, and the word says which it is.
 */
const OUTCOME = {
  stopped:
    '<svg viewBox="0 0 88 22" aria-hidden="true" focusable="false"><path class="cmp-ok" d="M4 11h38" stroke-width="2"/><path class="cmp-ok" d="M46 2v18" stroke-width="4" stroke-linecap="round"/></svg><span class="cmp-ok-word">Stopped</span>',
  through:
    '<svg viewBox="0 0 88 22" aria-hidden="true" focusable="false"><path class="cmp-gap" d="M46 1v5M46 16v5" stroke-width="4" stroke-linecap="round"/><path class="cmp-no" d="M4 11h74m-7-5 7 5-7 5" stroke-width="2"/></svg><span class="cmp-no-word">Gets through</span>',
} as const;

/**
 * draws which cases each answer stops, one column per answer
 * @param picture the picture as the author wrote it
 * @param path JSON path of `picture`, named verbatim by any refusal
 * @param keys the answers on offer, every one of which is a column
 * @returns the figure as HTML
 */
export function renderGates(
  picture: Gates,
  path: string,
  keys: AnswerKeys,
): string {
  const answers = [...keys];
  const cases = requireFilledArray<Gates["cases"][number]>(
    picture.cases,
    `${path}.cases`,
  ).map((entry, index) => {
    const at = `${path}.cases[${index}]`;
    requireObject(entry, at);
    const stoppedBy = requireArray<string>(entry.stoppedBy, `${at}.stoppedBy`);
    for (const [position, option] of stoppedBy.entries())
      keyOf(option, `${at}.stoppedBy[${position}]`, keys);

    return { label: requireString(entry.label, `${at}.label`), stoppedBy };
  });
  const head = answers
    .map(
      ([value, key]) =>
        `<th scope="col" data-o="${key}">${keyChip(key)}<span>${escapeHtml(value)}</span></th>`,
    )
    .join("");
  const rows = cases
    .map(
      ({ label, stoppedBy }) =>
        `<tr><th scope="row">${escapeHtml(label)}</th>${answers
          .map(
            ([value, key]) =>
              `<td data-o="${key}">${OUTCOME[stoppedBy.includes(value) ? "stopped" : "through"]}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("");
  const totals = answers
    .map(
      ([value, key]) =>
        `<td data-o="${key}">${cases.filter(({ stoppedBy }) => stoppedBy.includes(value)).length} of ${cases.length}</td>`,
    )
    .join("");
  const caption = optionalString(picture.caption, `${path}.caption`);

  return comparisonFrame("gates", {
    title: requireString(picture.title, `${path}.title`),
    body: `<div class="cmp-scroll"><table class="cmp-gates"><thead><tr><th scope="col">${escapeHtml(requireString(picture.heading, `${path}.heading`))}</th>${head}</tr></thead><tbody>${rows}</tbody><tfoot><tr><th scope="row">Stopped</th>${totals}</tr></tfoot></table></div>`,
    caption: caption && `<p>${escapeHtml(caption)}</p>`,
  });
}
