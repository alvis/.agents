import { escapeHtml } from "../escape.ts";

/**
 * draws the key an answer is found by
 * @param key the answer's letter or number
 * @returns the key, hidden from assistive technology because the answer's own
 *   name stands beside it
 */
export function keyChip(key: string): string {
  return `<span class="key" aria-hidden="true">${escapeHtml(key)}</span>`;
}
