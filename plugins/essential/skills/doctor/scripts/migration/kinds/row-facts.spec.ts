import { describe, expect, it } from "vitest";

import { readLegacyMarkdown } from "../legacy-markdown.ts";
import { tableCells } from "./row-facts.ts";

/**
 * the cells the converters' Markdown reader reads from one body row, escaped pipes undone
 * @param row a table body row under a three-column header
 * @returns the reader's cells as written, a short row padded with empty cells to the header's width
 */
function readerCells(row: string): string[] {
  const markdown = readLegacyMarkdown({ path: "works/lantern-index/state.md", source: `# Tasks\n\n| ID | Task | Depends on |\n| --- | --- | --- |\n${row}\n` });

  return markdown.tables[0]!.rows[0]!.cells.map(({ raw }) => raw.replace(/\\\|/g, "|"));
}

describe("fn:tableCells", () => {
  it.each([
    ["an escaped pipe", "| IDX01 | Pick a cadence, daily \\| weekly | — |", ["IDX01", "Pick a cadence, daily | weekly", "—"]],
    ["an escaped pipe in a code span", "| IDX01 | Rewrite (`daily\\|weekly`) | — |", ["IDX01", "Rewrite (`daily|weekly`)", "—"]],
    ["a bare pipe in a code span", "| IDX01 | Keep `a|b` | IDX02 |", ["IDX01", "Keep `a|b`", "IDX02"]],
    ["a code span of a longer backtick run", "| IDX01 | ``a`|b`` | IDX02 |", ["IDX01", "``a`|b``", "IDX02"]],
    ["a pipe in a link label", "| IDX01 | See [a|b](notes.md) | IDX02 |", ["IDX01", "See [a|b](notes.md)", "IDX02"]],
    ["a pipe in an attribute mapping", "| IDX01 | Tag {a|b} | IDX02 |", ["IDX01", "Tag {a|b}", "IDX02"]],
    ["a pipe after an escaped backslash", "| IDX01 | Ends in \\\\| IDX02 |", ["IDX01", "Ends in \\\\", "IDX02"]],
    ["a code span left open", "| IDX01 | `open|close | IDX02 |", ["IDX01", "`open|close | IDX02 |"]],
    ["no outer pipes", "IDX01 | Tokenize | IDX02", ["IDX01", "Tokenize", "IDX02"]],
    ["an empty last cell", "| IDX01 | Tokenize | |", ["IDX01", "Tokenize", ""]],
  ])("should split a row with %s into the cells the Markdown reader reads", (_, row, cells) => {
    expect(tableCells(row)).toEqual(cells);
    expect(readerCells(row)).toEqual([...cells, "", ""].slice(0, 3));
  });
});
