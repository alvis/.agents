import { DRAWINGS } from "./types/picture.ts";

import type { Block, CodeExcerpt, PageData, Section } from "./types.ts";

/** one block a board holds, against where in the data it sits. */
export interface Placed {
  /** the block itself, exactly as the author wrote it */
  block: Block;
  /** its JSON path, used verbatim by every refusal that names it */
  path: string;
}

/**
 * places every entry of a list, or none of a value that is not one
 * @param held the list, which may be malformed
 * @param at JSON path of `held`
 * @returns each entry with its own path
 */
function placed(held: unknown, at: string): Placed[] {
  return Array.isArray(held)
    ? held.map((block: Block, index) => ({ block, path: `${at}[${index}]` }))
    : [];
}

/**
 * lists the blocks one block holds directly, each with its own JSON path.
 *
 * a `disclosure` holds one list, a `variants` block holds one per item, and a
 * question holds its background and, where the author drew it, its picture.
 * The renderer's own comparisons are data rather than blocks, so a picture of
 * that kind holds nothing to walk.
 * @param block the block to look inside, which may be malformed
 * @param path JSON path of `block`
 * @returns every block directly inside it, in the order it draws them
 */
function heldBy(block: unknown, path: string): Placed[] {
  const container = block as {
    type?: unknown;
    blocks?: unknown;
    items?: unknown;
    background?: unknown;
    picture?: { type?: unknown } | null;
  } | null;
  if (container?.type === "variants")
    return Array.isArray(container.items)
      ? container.items.flatMap((item: { blocks?: unknown } | null, index) =>
          placed(item?.blocks, `${path}.items[${index}].blocks`),
        )
      : [];

  const { picture } = container ?? {};

  return [
    ...placed(container?.blocks, `${path}.blocks`),
    ...(DRAWINGS.some((type) => type === picture?.type)
      ? [{ block: picture as Block, path: `${path}.picture` }]
      : []),
    ...placed(container?.background, `${path}.background`),
  ];
}

/**
 * walks every block a list holds, including the ones a container nests.
 *
 * containers carry blocks of their own, and a flat walk saw none of them. One
 * walk, shared by everything that asks a question of a board's blocks, is what
 * keeps those answers from disagreeing: a picture behind a disclosure was once
 * resolved by the reader that recursed and missed by the one that did not, and
 * a Mermaid graph behind one shipped with neither its library nor a refusal
 * because the guard deciding that never looked inside.
 * anything that is not a list walks as an empty one, because this runs before
 * validation: `section.ts` and `disclosure.ts` both name a malformed `blocks`
 * by its JSON path, and a walk that trusted the shape crashed with a raw
 * TypeError first, replacing a refusal that reads with one that does not.
 * @param blocks the blocks to walk
 * @param at JSON path of `blocks`, extended as the walk descends
 * @returns every block met, each with its own JSON path, outermost first
 */
export function walkBlocks(blocks: Block[] | undefined, at: string): Placed[] {
  const descend = (held: Placed): Placed[] => [
    held,
    ...heldBy(held.block, held.path).flatMap(descend),
  ];

  return placed(blocks, at).flatMap(descend);
}

/**
 * walks every block a board holds: its map, then section by section.
 *
 * asked of the data rather than of the rendered page, because the answers
 * decide what rendering is handed: which files to read, and whether to fetch
 * 3.5 MB of graph runtime at all.
 * @param data the board's data, as read from disk
 * @returns every block on the board, each with its own JSON path
 */
export function pageBlocks(data: PageData): Placed[] {
  const sections: Section[] = Array.isArray(data?.sections) ? data.sections : [];

  return [
    ...(data?.map ? [{ block: data.map, path: "map" }] : []),
    ...sections.flatMap((section, index) =>
      walkBlocks(section?.blocks, `sections[${index}].blocks`),
    ),
  ];
}

/**
 * says whether a board holds a block of one type, at any depth.
 *
 * asked of the data rather than of the rendered HTML, because the answers
 * decide what rendering is handed: whether 3.5 MB of graph runtime is fetched
 * at all, and whether a page carries the sheet for a format it never draws.
 * Asked through the same walk that resolves a board's files, so a block behind
 * a disclosure is one this sees — read flat, a graph nested there once shipped
 * with the marker its loader matches on, no library to draw it, and no refusal
 * either.
 * @param data the board's data, as read from disk
 * @param type the block type to look for
 * @returns true where the board holds one
 */
export function usesBlock(data: PageData, type: Block["type"]): boolean {
  return pageBlocks(data).some((placed) => placed.block?.type === type);
}

/** one source excerpt a board holds, against where in the data it sits. */
export interface PlacedCode {
  /** the excerpt itself, exactly as the author wrote it */
  excerpt: CodeExcerpt;
  /** its JSON path, used verbatim by every refusal that names it */
  path: string;
}

/** one equation a board holds, against where in the data it sits. */
export interface PlacedMath {
  /** the block or run that carries the equation, which the builder writes to */
  holder: { typeset?: string };
  /** the TeX source exactly as the author wrote it, which may be malformed */
  tex: unknown;
  /** whether it is a block, set on its own line, or a run inside a sentence */
  display: boolean;
  /** JSON path of the TeX source, used verbatim by every refusal that names it */
  path: string;
}

/**
 * collects every equation on a board: each `math` block, and each `math` run.
 *
 * a run can sit in any rich-text field — a section's lede, a table cell, a
 * caption, a question's own text — so runs are found by walking every value a
 * section holds rather than by naming the fields that may carry one: a list of
 * fields is a list that misses the next one added, and an equation it missed
 * would reach the page with no markup and no stylesheet. A run is recognised
 * as an element of an array, because that is the only place `Rich` puts one;
 * the blocks come from the one block walk everything else shares.
 * @param data the board's data, as read from disk
 * @returns every equation on the board, blocks first, each with its own path
 */
export function mathOf(data: PageData): PlacedMath[] {
  const blocks = pageBlocks(data).flatMap(({ block, path }) =>
    block?.type === "math"
      ? [{ holder: block, tex: block.tex, display: true, path: `${path}.tex` }]
      : [],
  );

  return [
    ...blocks,
    ...mathRuns(data?.map, "map", false),
    ...mathRuns(data?.sections, "sections", false),
  ];
}

/**
 * finds every `math` run under one value, at any depth.
 * @param value the value to search, which may be any JSON
 * @param path JSON path of `value`
 * @param listed whether `value` is an element of an array, the only place a run sits
 * @returns every math run found, each with the path of its TeX source
 */
function mathRuns(value: unknown, path: string, listed: boolean): PlacedMath[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => mathRuns(item, `${path}[${index}]`, true));
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  if (listed && record.kind === "math")
    return [{ holder: record, tex: record.text, display: false, path: `${path}.text` }];

  return Object.entries(record).flatMap(([key, held]) =>
    mathRuns(held, `${path}.${key}`, false),
  );
}

/**
 * collects every source excerpt on a board, standalone or half of a pair.
 *
 * the CLI layer formats and colours excerpts before rendering, and a panel of
 * a pair is an excerpt like any other: missing them here would leave half of
 * every comparison unformatted and grey, which is exactly the half a reader is
 * comparing against.
 * @param data the board's data, as read from disk
 * @returns every excerpt on the board, each with its own JSON path
 */
export function codeExcerpts(data: PageData): PlacedCode[] {
  return pageBlocks(data).flatMap(({ block, path }) => {
    if (block?.type === "code") return [{ excerpt: block, path }];
    // a code diff is a pair whose highlighting the renderer works out itself
    if (block?.type !== "codepair" && block?.type !== "diff") return [];
    const panels = Array.isArray(block.panels) ? block.panels : [];

    return panels.map((excerpt, index) => ({
      excerpt,
      path: `${path}.panels[${index}]`,
    }));
  });
}
