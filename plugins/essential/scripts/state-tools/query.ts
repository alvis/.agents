/**
 * the query helpers a read and a find share, kept apart so `read.ts` can run a find without importing a module that imports it back
 */

import type { NodeQuery } from "contextual-markdown@1.1.0";

/** an attribute filter: a value for equality, a list for any of, or `{ not: value }` */
export type StateWhere = Readonly<Record<string, unknown>>;

/** most differing characters at which a same-length ref still counts as a typo for another */
const TYPO_DISTANCE = 2;

/**
 * turns a filter into `select`'s form: a list means any of
 * @param where the filter an agent wrote
 * @returns the filter `select` takes, undefined for none
 */
export function whereOf(where: StateWhere | undefined): NodeQuery["where"] {
  if (where === undefined) return undefined;

  return Object.fromEntries(
    Object.entries(where).map(([key, value]) => [key, Array.isArray(value) ? { in: value } : value]),
  ) as NodeQuery["where"];
}

/**
 * tells whether two refs of equal length differ in at most {@link TYPO_DISTANCE} characters, the slip a reader makes copying a ref
 * @param left one ref
 * @param right the other
 * @returns true when the refs are a likely typo of each other
 */
export function isTypo(left: string, right: string): boolean {
  return left.length === right.length && [...left].filter((char, index) => char !== right[index]).length <= TYPO_DISTANCE;
}
