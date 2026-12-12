/**
 * the discovery migration (option E): `works/<id>/state/discovery.md`. A live
 * observation needs the instant it was observed, and no legacy ledger row
 * records one, so every ledger row becomes an unverified observation in the
 * file's history and no live discovery document is written. A discovery file
 * shaped as a child stream (`State role`, a task table) keeps that header and
 * its tasks in history the way a refused child stream does; every other line
 * stays raw.
 */

import { HistoryBuilder } from "../history.ts";
import { readLegacyMarkdown } from "../legacy-markdown.ts";
import { Coverage, headingSlug, notMarkdown } from "./coverage.ts";
import { tableCells } from "./row-facts.ts";
import { placeStreamBody, placeStreamHistory, withHistory } from "./stream.ts";
import { legacyTaskFacts } from "./tasks.ts";

import type { Conversion, ConvertContext, KindMigration, LegacyDocument, ParityFacts } from "../contract.ts";
import type { Table } from "../legacy-markdown.ts";

/** the columns that make a table an evidence ledger */
const LEDGER_COLUMNS = ["ID", "Kind", "Statement"] as const;

/** the ledger column that holds the observation's evidence */
const EVIDENCE_COLUMN = "Source or evidence";

/**
 * tells whether a table is an evidence ledger
 * @param table a table of the file
 * @returns true when its header names an ID, a kind, and a statement
 */
function isLedger(table: Pick<Table, "header">): boolean {
  const columns = new Set(table.header.map(({ text }) => text.trim()));

  return LEDGER_COLUMNS.every((column) => columns.has(column));
}

/**
 * places each ledger row as an unverified observation
 * @param table the ledger
 * @param history the file's history
 */
function placeLedger(table: Table, history: HistoryBuilder): void {
  const columns = table.header.map(({ text }) => text.trim());

  for (const row of table.rows) {
    const value = (column: string) => row.cells[columns.indexOf(column)]?.raw.trim() ?? "";
    const id = value("ID");
    const evidence = value(EVIDENCE_COLUMN);
    const original = Object.fromEntries(
      columns.flatMap((column) =>
        ["ID", "Statement", EVIDENCE_COLUMN].includes(column) || value(column) === "" ? [] : [[column, value(column)]],
      ),
    );

    history.unverified(
      { start: row.line, end: row.line },
      "observation",
      `obs-${headingSlug(id)}`,
      evidence ? { evidence } : {},
      evidence ? ["observedAt", "evidence"] : ["observedAt"],
      "the ledger row records no observation time, and its evidence is prose rather than a bound locator",
      {
        body: value("Statement") || "(no statement)",
        origin: { ...(id && { legacyId: id }), ...(Object.keys(original).length && { original }) },
        facts: id ? [`observation:${id}`] : [],
      },
    );
  }
}

/**
 * the ledger ids a discovery file's rows name, read line by line so the reader
 * under test cannot also be the witness
 * @param source legacy Markdown
 * @returns `observation:<id>` facts
 */
function ledgerFacts(source: string): string[] {
  const facts: string[] = [];
  let ledger = false;

  for (const line of source.split(/\r?\n/)) {
    if (!line.startsWith("|")) {
      ledger = false;
      continue;
    }

    const cells = tableCells(line);

    if (LEDGER_COLUMNS.every((column) => cells.includes(column))) ledger = cells[0] === "ID";
    else if (ledger && cells[0] && !/^:?-+:?$/.test(cells[0])) facts.push(`observation:${cells[0]}`);
  }

  return facts;
}

/**
 * converts one legacy discovery file into history only
 * @param document the legacy `state/discovery.md`
 * @param context the scope's converter context
 * @returns the unconvertible conversion with the file's history
 */
function convert(document: LegacyDocument, context: ConvertContext): Conversion<"discovery"> {
  const refused = notMarkdown(document);

  if (refused) return refused;

  const markdown = readLegacyMarkdown(document);
  const workId = /^(?:works|archive)\/([^/]+)\//.exec(document.path)?.[1];
  const history = new HistoryBuilder(document, context, workId);
  const coverage = new Coverage(markdown);

  placeStreamHistory({ document, context, markdown, history, coverage });

  for (const table of markdown.tables.filter(isLedger)) {
    placeLedger(table, history);
    coverage.mark(table.range.start, table.range.end);
  }

  placeStreamBody(markdown, history, coverage, "discovery has no live conversion in this probe");
  coverage.rawRest(history, "unmapped-section", "discovery text no node type fits");

  return { status: "unconvertible", residue: history.residue, ...withHistory(history) };
}

/** the discovery migration */
export const discoveryMigration: KindMigration<"discovery"> = {
  kind: "discovery",
  convert,
  legacyFacts: (document): ParityFacts => {
    const tasks = legacyTaskFacts(document.source);

    return { ids: [...tasks.ids, ...ledgerFacts(document.source)], statuses: [], edges: tasks.edges, evidence: [], links: [] };
  },
  convertedFacts: (): ParityFacts => ({ ids: [], statuses: [], edges: [], evidence: [], links: [] }),
};
