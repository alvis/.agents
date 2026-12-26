import { comparisonFrame, keyChip, keyOf, requireEvery } from "./frame.ts";
import { escapeHtml } from "../escape.ts";
import {
  optionalString,
  requireFilledArray,
  requireObject,
  requireOneOf,
  requirePercent,
  requireString,
} from "../validate.ts";

import type { LifespanRow, Lifespans } from "../types/picture.ts";
import type { AnswerKeys } from "./frame.ts";

/**
 * draws how long each answer keeps something, against shared moments
 * @param picture the picture as the author wrote it
 * @param path JSON path of `picture`, named verbatim by any refusal
 * @param keys the answers on offer
 * @returns the figure as HTML
 */
export function renderLifespans(
  picture: Lifespans,
  path: string,
  keys: AnswerKeys,
): string {
  const marks = requireFilledArray<Lifespans["marks"][number]>(
    picture.marks,
    `${path}.marks`,
  ).map((mark, index) => {
    const at = `${path}.marks[${index}]`;
    requireObject(mark, at);

    return {
      label: requireString(mark.label, `${at}.label`),
      at: requirePercent(mark.at, `${at}.at`),
    };
  });
  const rows = requireFilledArray<LifespanRow>(picture.rows, `${path}.rows`);
  const bars = rows
    .map((row, index) => {
      const at = `${path}.rows[${index}]`;
      requireObject<LifespanRow>(row, at);
      const until = requireOneOf(
        row.until,
        marks.map(({ label }) => label),
        `${at}.until`,
      );
      const width = marks.find(({ label }) => label === until)?.at;
      // a row naming no answer is what every answer shares, so it is hatched
      // like anything else that is not being compared, and carries no key
      const key =
        row.option === undefined
          ? undefined
          : keyOf(row.option, `${at}.option`, keys);
      const tone =
        row.tone === undefined
          ? undefined
          : requireOneOf(row.tone, ["bad"] as const, `${at}.tone`);
      const is = key === undefined ? "hatched" : (tone ?? "solid");

      return `<div class="cmp-row"${key === undefined ? "" : ` data-o="${key}"`}>${key === undefined ? "<span></span>" : keyChip(key)}<div>${row.option === undefined ? "" : `<span class="sr-only">${escapeHtml(row.option)}: </span>`}<div class="cmp-track" aria-hidden="true"><span class="cmp-stretch" data-is="${is}" style="left:0;width:${width}%"></span></div><div class="cmp-note"><p>${escapeHtml(requireString(row.note, `${at}.note`))}</p></div></div></div>`;
    })
    .join("");
  requireEvery(
    rows.flatMap(({ option }) => (option === undefined ? [] : [option])),
    `${path}.rows`,
    keys,
  );
  const ticks = marks
    .map(
      ({ label, at }) => `<span style="left:${at}%">${escapeHtml(label)}</span>`,
    )
    .join("");
  const caption = optionalString(picture.caption, `${path}.caption`);

  return comparisonFrame("lifespans", {
    title: requireString(picture.title, `${path}.title`),
    body: `<div class="cmp-rows">${bars}<div class="cmp-axis" aria-hidden="true"><span></span><div class="cmp-ticks">${ticks}</div></div></div>`,
    caption: caption && `<p>${escapeHtml(caption)}</p>`,
  });
}
