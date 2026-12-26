import { freshIds } from "./id.ts";

import type { AskedBoard } from "./basis.ts";
import type { PageIds } from "./id.ts";
import type { BoardSet } from "./types/set.ts";

/**
 * everything a block needs that is not the block.
 *
 * it is one argument rather than several because the list grows: ids came
 * first, files arrived with inlined assets, and a block that needs neither
 * should not have to name both. Passing a context also keeps the reading
 * order right — a block is rendered *in* a page, and this is the page.
 */
export interface PageContext {
  /** the ids the page has claimed so far, one set per kind, extended in place */
  ids: PageIds;
  /**
   * files the CLI layer read and resolved, keyed by the `src` the author
   * wrote.
   *
   * the renderer stays pure by being handed contents rather than paths; a
   * block whose `src` is missing from this map refuses by name rather than
   * reaching for the disk itself.
   */
  files: Record<string, string>;
  /** the narrowest column each diagram drawn so far fits, extended in place */
  drawn: Set<number>;
  /** the id of the board being drawn, which is what marks it as current */
  id: string;
  /**
   * what the whole board asks, read from the data before any of it is drawn.
   *
   * a question names the ones it depends on, and a map names the ones that act
   * on it, wherever each sits; neither can wait for the page to be drawn.
   */
  asked: AskedBoard;
  /**
   * every section id the board declares, read from the data before any of it
   * is drawn.
   *
   * `ids.section` cannot answer this: it fills as the sections render, so a
   * block naming a section further down the page would be checked against a
   * set that does not hold it yet. A block that links to a section is checked
   * against what the author wrote, wherever the target sits.
   */
  sections: Set<string>;
  /**
   * whether the board asks any quiz question at all, read from the data
   * before any of it is drawn.
   *
   * a gate is a verdict over the quiz questions on its page, and one with none
   * to score is a merge nobody was ever asked about. Read from the data for
   * the same reason `sections` is: a gate is drawn last and the questions it
   * scores sit above it, so a set filled as the page renders would answer this
   * correctly only by accident of order.
   */
  quizzed: boolean;
  /**
   * every board of the run, when this board was rendered as part of one.
   *
   * a hub indexes it and every board lists it; a board rendered on its own
   * has neither, which is why this is optional rather than an empty set.
   */
  set?: BoardSet;
}

/**
 * builds an empty context, for a page that claims no ids and inlines nothing.
 * @returns a fresh context
 */
export function emptyContext(): PageContext {
  return {
    ids: freshIds(),
    files: {},
    drawn: new Set(),
    id: "page",
    asked: { questions: new Map(), principles: [], indexed: false },
    quizzed: false,
    sections: new Set(),
  };
}
