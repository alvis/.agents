import { RenderError } from "../error.ts";
import { escapeHtml } from "../escape.ts";

/** the answers a picture compares, each against the key its option wears. */
export type AnswerKeys = Map<string, string>;

/**
 * draws the key an answer is found by, the same one its option wears
 * @param key the answer's letter or number
 * @returns the key, hidden from assistive technology because the answer's own
 *   name stands beside it
 */
export function keyChip(key: string): string {
  return `<span class="key" aria-hidden="true">${escapeHtml(key)}</span>`;
}

/**
 * looks up the key of an answer a picture names, refusing one not on offer
 * @param option the answer's `value`, as the picture names it
 * @param path JSON path of `option`, named verbatim by the refusal
 * @param keys the answers on offer
 * @returns the answer's key
 */
export function keyOf(option: unknown, path: string, keys: AnswerKeys): string {
  const key = keys.get(option as string);
  if (key === undefined)
    throw new RenderError(
      `${path}: ${JSON.stringify(option)} is not an answer to this question, which offers ${[...keys.keys()].map((value) => JSON.stringify(value)).join(", ")}`,
    );

  return key;
}

/**
 * refuses a picture that leaves an answer out.
 *
 * the picture exists to show the answers against each other, and one missing
 * from it reads as one that was never a real choice.
 * @param drawn every answer the picture draws
 * @param path JSON path of the rows, named verbatim by the refusal
 * @param keys the answers on offer
 */
export function requireEvery(
  drawn: string[],
  path: string,
  keys: AnswerKeys,
): void {
  const missing = [...keys.keys()].filter((value) => !drawn.includes(value));
  if (missing.length)
    throw new RenderError(
      `${path}: leaves out ${missing.map((value) => JSON.stringify(value)).join(", ")}; the picture has to show every answer`,
    );
}

/** what every comparison is drawn from, whichever kind it is. */
export interface FrameParts {
  /** the picture's own heading */
  title: string;
  /** the drawing */
  body: string;
  /** what to take from it, already drawn, where the author said */
  caption?: string;
  /** attributes the kind's own behaviour reads */
  attributes?: string;
}

/**
 * draws the frame every comparison sits in
 * @param kind the comparison's type, which the stylesheet selects on
 * @param parts what the frame holds
 * @returns the figure as HTML
 */
export function comparisonFrame(kind: string, parts: FrameParts): string {
  const { title, body, caption, attributes = "" } = parts;

  return `<figure class="cmp" data-cmp="${kind}"${attributes}><figcaption class="cmp-title">${escapeHtml(title)}</figcaption>${body}${caption ? `<div class="cmp-caption">${caption}</div>` : ""}</figure>`;
}
