import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildAssets } from "../bundle.ts";
import { renderPage } from "../page.ts";

import type { Block, PageData, Section } from "../types.ts";

/** how a module says a hook must be there: a query it refuses to null-check. */
const HOOK = /querySelector(?:<[^>]*>)?\(\s*"(\[[^"]+\])"\s*\)!/g;

const sources = await Promise.all(
  (await readdir(import.meta.dirname))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".spec.ts"))
    .map((name) => readFile(join(import.meta.dirname, name), "utf8")),
);

/**
 * every hook the runtime demands rather than tests for.
 *
 * read out of the runtime's own source, and out of all of it rather than the
 * entry module alone: `installDrawer` asserts hooks of its own, and a board
 * missing one throws on load exactly as a missing `[data-drawer]` does.
 */
const HOOKS = [
  ...new Set(
    sources.flatMap((text) => [...text.matchAll(HOOK)].map(([, held]) => held!)),
  ),
];

/**
 * the hooks whose contract belongs to a decision question rather than to the
 * page: `installVerdicts` reaches for the note inside the field it was pressed
 * in, so a board carrying no decision carries no note and is right not to.
 */
const DECIDING = ["[data-verdict-note]"];

/** the hooks every question's card is repainted and noted through. */
const CARRYING = ["[data-ask-glyph]", "[data-ask-state]", "[data-ask-clear]", "[data-ask-words]"];

/** the hooks a principle takes the reader's side through. */
const STATING = [
  "[data-stance]",
  "[data-agree]",
  "[data-disagree]",
  "[data-stance-note]",
  "[data-stance-reason]",
];

/** the hooks the index is repainted through. */
const INDEXING = ["[data-spine-glyph]", "[data-spine-state]", "[data-triage-count]"];

/** the hooks a question's pin on a drawing is repainted through. */
const PINNING = ["[data-pin-shape]", "[data-pin-name]"];

/** the hooks a part of the page owes, and only a board that has the part. */
const SCOPED = [...DECIDING, ...CARRYING, ...STATING, ...INDEXING, ...PINNING];

/**
 * every hook the drawer's reply half is drawn from, present together or absent
 * together: a board that asks nothing draws no tally, no reply and nothing to
 * copy rather than a count that could only ever say zero.
 */
const REPLYING = [
  "[data-reply-open]",
  "[data-copy]",
  "[data-copy-status]",
  "[data-reply-dialog]",
  "[data-chip-strip]",
  "[data-unanswered-count]",
  "[data-reply]",
];

/** the hooks every board must carry, whatever it is about. */
const REQUIRED = HOOKS.filter(
  (selector) => !SCOPED.includes(selector) && !REPLYING.includes(selector),
);

const assets = await buildAssets();

/**
 * renders a one-section board and returns its markup alone.
 *
 * scripts and stylesheets carry the selectors verbatim, so searching the whole
 * document would find each hook in the text that asked for it rather than in
 * the element that has to answer it.
 * @param blocks the section's blocks
 * @param section what the section carries besides them
 * @returns the page markup, scripts and stylesheets removed
 */
function markup(blocks: Block[], section: Partial<Section> = {}): string {
  const data: PageData = {
    kind: "guided-interview",
    id: "fixture",
    action: "Interview",
    title: "Fixture",
    masthead: { eyebrow: "e", headline: "h", lede: "l" },
    sections: [{ id: "s", label: "S", title: "T", lede: "Why.", blocks, ...section }],
    reply: { heading: "Reply", template: "{{answers}}" },
  };

  return renderPage(data, assets).replace(
    /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g,
    "",
  );
}

/**
 * whether markup carries an attribute under exactly this name; whole name, not
 * substring, because `data-reply` reads straight through `data-reply-dialog`
 * @param html the markup to search
 * @param selector the attribute selector a module asserts on, brackets and all
 * @returns true where the attribute is present under that name
 */
function carries(html: string, selector: string): boolean {
  return new RegExp(`\\s${selector.slice(1, -1)}(?=[\\s=>/])`).test(html);
}

/** a board that asks a choice and a decision. */
const ASKING = markup([
  { type: "choice", id: "c", ref: "Q1", label: "C", ask: "A", choices: [{ value: "one" }] },
  { type: "decision", id: "d", ref: "D1", label: "L", ask: "A?", undo: { how: "easy", why: "One flag turns it off." } },
] as Block[]);

/** a board that states a principle, and asks enough that an index takes the drawer's place. */
const STATED = markup(
  ["C1", "C2", "C3", "C4", "C5"].map((ref) => ({
    type: "choice",
    id: ref,
    ref,
    label: ref,
    ask: "A?",
    choices: [{ value: "one" }, { value: "two" }],
  })) as Block[],
  { principle: { against: { question: "C1", options: ["two"] } } },
);

/** a board whose drawing names the question it asks. */
const PINNED = markup([
  { type: "diagram", title: "Ways in", nodes: [{ id: "a", label: "A", layer: 0, asks: ["c"] }, { id: "b", label: "B", layer: 1 }], edges: [{ from: "a", to: "b" }] },
  { type: "choice", id: "c", ref: "Q1", label: "C", ask: "A", choices: [{ value: "one" }] },
] as Block[]);

/** a board that only reads. */
const READING = markup([{ type: "prose", text: "A sentence." }] as Block[]);

describe("the hooks the runtime demands", () => {
  it("should draw every hook the runtime demands, whether the board asks or reads", () => {
    // a demanded hook that is missing throws on load and leaves the board dead
    const missing = [ASKING, STATED, READING].flatMap((html) =>
      REQUIRED.filter((selector) => !carries(html, selector)),
    );

    expect(REQUIRED).toContain("[data-drawer]");
    expect(missing).toStrictEqual([]);
  });

  it("should draw the whole reply half on a board that asks", () => {
    expect(REPLYING.filter((selector) => !carries(ASKING, selector))).toStrictEqual([]);
  });

  it("should draw none of the reply half on a board that only reads", () => {
    // a partial half would offer a reader a message it cannot fill or show
    expect(REPLYING.filter((selector) => carries(READING, selector))).toStrictEqual([]);
  });

  it("should give a decision question the note its verdict reveals", () => {
    const field =
      /<fieldset[^>]*data-question-kind="decision"[\s\S]*?<\/fieldset>/.exec(ASKING)?.[0] ?? "";

    expect(DECIDING.filter((selector) => !carries(field, selector))).toStrictEqual([]);
  });

  it("should give every question's card the parts it is repainted through", () => {
    const cards = ASKING.match(/<details[^>]*data-ask=[\s\S]*?<\/details>/g) ?? [];
    const missing = cards.flatMap((card) => CARRYING.filter((selector) => !carries(card, selector)));

    expect(cards).toHaveLength(2);
    expect(missing).toStrictEqual([]);
  });

  it("should give a principle and the index the parts they are repainted through", () => {
    const missing = [...STATING, ...INDEXING].filter((selector) => !carries(STATED, selector));

    expect(missing).toStrictEqual([]);
  });

  it("should give a pin the parts it is repainted through, in the drawing and in the list", () => {
    const pins = PINNED.match(/<a class="ask-pin"[\s\S]*?<\/a>/g) ?? [];
    const missing = pins.flatMap((pin) => PINNING.filter((selector) => !carries(pin, selector)));

    expect(pins).toHaveLength(2);
    expect(missing).toStrictEqual([]);
  });

  it("should name the page its answers are saved under", () => {
    // the id keys every answer and note; without it a board would read and
    // write another board's saved state
    expect(ASKING).toContain('data-page-id="fixture"');
  });
});
