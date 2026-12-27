import { requireFilledArray, requireOneOf } from "../validate.ts";
import { CHOICE_TAGS } from "../types.ts";

import type { Tag } from "../types.ts";

/**
 * draws a choice's tags as pills, refusing any outside `questions.md`'s closed
 * vocabulary
 * @param tags the author-supplied tags, or `undefined` for an untagged choice
 * @param id document id the option's `aria-describedby` points at, so the
 *   tags stay announced once they are out of the radio's accessible name
 * @param at JSON path of the owning choice, extended by the refusal
 * @returns the pills as HTML, or `""` when the choice carries no tags
 */
export function renderTags(tags: unknown, id: string, at: string): string {
  if (tags === undefined) return "";
  const path = `${at}.tags`;
  // an unrecognised word reads as an endorsement the page never made —
  // `Blessed` looks exactly as official as `Recommended` —
  // so the vocabulary is closed at validation time rather than at style time
  const known = requireFilledArray<unknown>(tags, path).map((tag, index) =>
    requireOneOf(tag, CHOICE_TAGS, `${path}[${index}]`),
  );
  // the recommendation reads straight after the answer's name, whatever order
  // the author listed the tags in
  const ordered = [
    ...known.filter((tag) => tag === "Recommended"),
    ...known.filter((tag) => tag !== "Recommended"),
  ];

  return `<span class="tags" id="${id}">${ordered.map(drawTag).join("")}</span>`;
}

/**
 * draws one tag as a pill the sheet gives a hue of its own
 * @param tag the tag, already known to be in the vocabulary
 * @returns the pill as HTML
 */
export function drawTag(tag: Tag): string {
  return `<span class="tag" data-tag="${tag}">${tag}</span>`;
}
