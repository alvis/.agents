import { requireFilledArray, requireOneOf } from "../validate.ts";
import { CHOICE_TAGS } from "../types.ts";

/**
 * draws a choice's tags as words, refusing any outside `questions.md`'s closed
 * vocabulary.
 *
 * only `Recommended` is outlined, because it is the one the reader's answer is
 * compared against; the rest describe the answer and are drawn as plain words.
 * @param tags the author-supplied tags, or `undefined` for an untagged choice
 * @param id document id the option's `aria-describedby` points at, so the
 *   tags stay announced once they are out of the radio's accessible name
 * @param at JSON path of the owning choice, extended by the refusal
 * @returns the words as HTML, or `""` when the choice carries no tags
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
  const words = known.map((value) =>
    value === "Recommended"
      ? `<span class="recommended">${value}</span>`
      : `<span class="tag">${value}</span>`,
  );
  // the recommendation reads straight after the answer's name, whatever order
  // the author listed the tags in
  const ordered = [
    ...words.filter((_, index) => known[index] === "Recommended"),
    ...words.filter((_, index) => known[index] !== "Recommended"),
  ];

  return `<span class="tags" id="${id}">${ordered.join("")}</span>`;
}
