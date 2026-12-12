/**
 * the legacy task table (`| ID | Mark | Status | Task | Depends on | Required |
 * Acceptance | Owner | Evidence / next action |`), shared by the stream root,
 * child streams, and child-shaped discovery files: a row the task schema
 * accepts becomes a live task with an evidence node, a row it refuses becomes
 * an unverified history task, and a row whose id is off the task-id grammar,
 * or that has no live document to sit in, becomes a raw history node.
 */

import { posix } from "node:path";

import { TaskAttributes } from "../../../../../scripts/state-model/stream.ts";
import { legacyCriteria } from "./charter.ts";
import { headingSlug } from "./coverage.ts";
import { tableCells } from "./row-facts.ts";

import type { EntityBlockInput } from "../../../../../scripts/state-codec.ts";
import type {
  ConvertContext,
  LegacyDocument,
  ParityFacts,
  Residue,
} from "../contract.ts";
import type { HistoryBuilder, Span } from "../history.ts";
import type { Table, TableRow } from "../legacy-markdown.ts";

type TaskInput = EntityBlockInput<"stream", "task">;
type EvidenceInput = EntityBlockInput<"stream", "evidence">;

/** a task id the task-ref grammar accepts: three capitals, optionally a two-digit child number */
export const TASK_ID = /^[A-Z]{3}(?:0[1-9]|[1-9][0-9])?$/;

/** statuses `TaskAttributes` names */
const STATUSES = new Set([
  "planned",
  "working",
  "done",
  "failed",
  "blocked",
  "superseded",
  "cancelled",
]);

/** legacy status words that name a schema status under another spelling; the legacy word stays in `origin.original.status` */
const STATUS_SPELLINGS: Readonly<Record<string, string>> = {
  completed: "done",
  "in progress": "working",
  in_progress: "working",
  "in-progress": "working",
};

/** the canonical legacy mark of each status, used when the status cell names none */
const MARKS: Readonly<Record<string, string>> = {
  "✓": "done",
  "⧗": "working",
  "-": "planned",
  X: "failed",
  "!": "blocked",
  "↪": "superseded",
  "⊘": "cancelled",
};

/** spellings that name nothing in a legacy cell */
const PLACEHOLDER = /^(?:|—|–|-|none\.?|n\/a)$/i;

/** what converting one task table yields */
export interface TaskTable {
  readonly tasks: TaskInput[];
  readonly evidence: EvidenceInput[];
  readonly residue: Residue[];
  /** the ids this table placed, which a later table of the same document repeats only as raw */
  readonly ids: ReadonlySet<string>;
}

/** where the rows of a table go */
export interface TaskTableOptions {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly history: HistoryBuilder;
  /**
   * why no row may be live (a stream whose root cannot be live); every row then
   * goes to the history document, in its normal form when the schema accepts it.
   * When absent, rows the schema accepts become live tasks of the document
   */
  readonly homeless?: string;
  /** ids earlier tables of the same document placed */
  readonly placed?: ReadonlySet<string>;
}

/**
 * tells whether a header row is the legacy task table's
 * @param header header cells' plain text
 * @returns true for `| ID | Mark | Status | Task | … |`
 */
export function isTaskTable(header: readonly string[]): boolean {
  return (
    header[0] === "ID" && header.includes("Status") && header.includes("Task")
  );
}

/**
 * the plain text of a cell by its header
 * @param row table row
 * @param column header text
 * @returns trimmed text, empty when absent
 */
function cell(row: TableRow, column: string): string {
  const value = [...row.values.entries()].find(([key]) =>
    key.startsWith(column),
  )?.[1];

  return value?.text.trim() ?? "";
}

/**
 * splits `<summary> [targets: a, b|none]`
 * @param text the Task cell
 * @returns summary and targets, targets undefined when the cell names none
 */
function splitTargets(text: string): { summary: string; targets?: string[] } {
  const match = /^(.*?)\s*\[targets:\s*([^\]]*)\]\s*$/.exec(text);

  if (!match) return { summary: text };

  const list = (match[2] ?? "").trim();

  return {
    summary: (match[1] ?? "").trim(),
    targets: /^none$/i.test(list)
      ? []
      : list
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
  };
}

/**
 * reads the status a row records
 * @param row table row
 * @returns the schema status and the legacy word when it differs, or the raw word when nothing maps
 */
function statusOf(row: TableRow): { status?: string; legacy: string } {
  const legacy = cell(row, "Status");
  const word = legacy
    .replace(/^[^\p{L}]+/u, "")
    .toLowerCase()
    .trim();

  if (STATUSES.has(word)) return { status: word, legacy };

  if (STATUS_SPELLINGS[word]) return { status: STATUS_SPELLINGS[word], legacy };

  const mark = MARKS[cell(row, "Mark")];

  return mark ? { status: mark, legacy } : { legacy };
}

/**
 * parses the legacy owner cell `role: R; agent: A; planned: model=M, effort=E; …`
 * @param text the Owner cell
 * @returns the owner (the cell as the role when it names no `role:`), and whether the mapping left part of the cell out
 */
function ownerOf(text: string): {
  owner?: Record<string, unknown>;
  lossy: boolean;
} {
  if (PLACEHOLDER.test(text)) return { lossy: false };

  const parts = new Map(
    text.split(/;\s*/).flatMap((part) => {
      const match = /^(\w+):\s*(.*)$/.exec(part.trim());

      return match ? [[match[1]!, match[2]!.trim()] as const] : [];
    }),
  );
  const settings = (value?: string) => {
    const match = value && /model=([^,]+),\s*effort=(\S+)/.exec(value);

    return match
      ? { model: match[1]!.trim(), effort: match[2]!.trim() }
      : undefined;
  };
  const role = parts.get("role");

  if (!role) return { owner: { role: text }, lossy: true };

  const planned = settings(parts.get("planned"));
  const observed = settings(parts.get("observed"));
  const text_ = (key: string) => {
    const value = parts.get(key);

    return value && !PLACEHOLDER.test(value) ? value : undefined;
  };

  // `observed: same` and other prose the settings grammar does not read stay in origin.original.owner
  const lossy =
    (parts.has("observed") &&
      !observed &&
      !PLACEHOLDER.test(parts.get("observed")!)) ||
    (parts.has("planned") &&
      !planned &&
      !PLACEHOLDER.test(parts.get("planned")!));

  return {
    lossy,
    owner: {
      role,
      ...(text_("agent") && { agent: text_("agent") }),
      ...(planned && { planned }),
      ...(observed && { observed }),
      ...(text_("checkpoint") && { checkpoint: text_("checkpoint") }),
      ...(text_("review") && { review: [text_("review")] }),
    },
  };
}

/**
 * the id a row names, without code spans or link syntax
 * @param row table row
 * @returns the id text
 */
function idOf(row: TableRow): string {
  return (row.cells[0]?.text ?? "").trim();
}

/**
 * the dependency ids a row names
 * @param row table row
 * @returns ids, empty for a placeholder
 */
function dependenciesOf(row: TableRow): string[] {
  const text = cell(row, "Depends on");

  return PLACEHOLDER.test(text)
    ? []
    : text
        .split(/,\s*/)
        .map((value) => value.trim())
        .filter(Boolean);
}

/**
 * the parity facts one row carries, read from the row's own cells
 * @param row table row
 * @returns id, status, and edge facts
 */
function rowFacts(row: TableRow): string[] {
  const id = idOf(row);
  const status = statusFact(cell(row, "Status"));

  return [
    `task:${id}`,
    ...(status ? [`task:${id}=${status}`] : []),
    ...dependenciesOf(row).map((to) => `depends:task:${id}->task:${to}`),
  ];
}

/**
 * the charter success criteria an acceptance cell names; only a charter that migrates has criteria to link,
 * and only those its legacy rows define, so a cited criterion a later charter revision removed is dropped
 * @param acceptance the row's Acceptance cell
 * @param context the scope's converter context
 * @param from state-root-relative path of the document the task lands in
 * @returns one charter link from the task's document per defined `SC-<n>` the cell names, and each cited id the migrating charter does not define
 */
function criteriaOf(
  acceptance: string,
  context: ConvertContext,
  from: string,
): { readonly linked: string[]; readonly dropped: string[] } {
  const path = `${context.scope}/goal.md`;
  const charter = context.migrates(path) ? context.documents.get(path) : undefined;
  const defined = new Set(charter ? legacyCriteria(charter.source) : []);
  const link = posix.relative(posix.dirname(from), `${context.scope}/goal.mdcx`);
  const cited = [...acceptance.matchAll(/\bSC-(\d+)\b/g)].map(([id, n]) => ({ id: id!, ref: `sc-${n}` }));

  return {
    linked: cited.filter(({ ref }) => defined.has(ref)).map(({ ref }) => `${link}#${ref}`),
    dropped: charter ? cited.filter(({ ref }) => !defined.has(ref)).map(({ id }) => id) : [],
  };
}

/**
 * the legacy cells the typed task cannot reproduce, kept as its origin
 * @param row the legacy row
 * @param state the row's typed status and its legacy words
 * @param state.status the typed status, when the words map to one
 * @param state.legacy the legacy status words
 * @param dropped what the mapping dropped
 * @param dropped.edges whether any dependency was dropped
 * @param dropped.criteria whether any cited criterion was dropped
 * @param lossy whether the owner cell lost detail in the mapping
 * @returns each cell whose typed form differs from its words
 */
function originalCells(
  row: TableRow,
  { status, legacy }: { readonly status?: string; readonly legacy: string },
  dropped: { readonly edges: boolean; readonly criteria: boolean },
  lossy: boolean,
): { readonly status?: string; readonly dependsOn?: string; readonly acceptance?: string; readonly owner?: string } {
  return {
    ...(status !== undefined &&
      legacy.toLowerCase().replace(/^[^\p{L}]+/u, "") !== status && {
        status: legacy,
      }),
    ...(dropped.edges && { dependsOn: cell(row, "Depends on") }),
    ...(dropped.criteria && { acceptance: cell(row, "Acceptance") }),
    ...(lossy && { owner: cell(row, "Owner") }),
  };
}

/**
 * maps one canonical-id row onto task attributes
 * @param row table row
 * @param live ids of the rows that become live tasks; an edge to any other id is dropped
 * @param context the scope's converter context
 * @returns the attributes, the body, the schema verdict, and what the mapping dropped
 */
function rowAttributes(
  row: TableRow,
  live: ReadonlySet<string>,
  context: ConvertContext,
  from: string,
) {
  const id = idOf(row);
  const { status, legacy } = statusOf(row);
  const { summary, targets } = splitTargets(cell(row, "Task"));
  const required = { yes: true, no: false }[
    cell(row, "Required").toLowerCase()
  ];
  const acceptance = cell(row, "Acceptance");
  const criteria = criteriaOf(acceptance, context, from);
  const evidenceText = cell(row, "Evidence");
  const { owner, lossy } = ownerOf(cell(row, "Owner"));
  const dependencies = dependenciesOf(row);
  const kept = dependencies.filter((to) => live.has(to));
  const dropped = dependencies.filter((to) => !live.has(to));
  const evidenceRef = `ev-task-${id.toLowerCase()}`;
  const original = originalCells(row, { status, legacy }, { edges: dropped.length > 0, criteria: criteria.dropped.length > 0 }, lossy);
  const statusFields =
    status === "blocked" && /\bunblock:/i.test(evidenceText)
      ? { unblock: evidenceText.replace(/^.*?\bunblock:\s*/i, "") }
      : {};
  const attributes = {
    ...(Object.keys(original).length && {
      origin: { line: row.line, original },
    }),
    status: status ?? legacy,
    summary,
    targets,
    dependsOn: kept.map((to) => `task-${to}`),
    required,
    acceptance: criteria.linked,
    owner,
    ...(status === "done" && evidenceText && { evidence: [`#${evidenceRef}`] }),
    ...statusFields,
  };
  const body = [
    acceptance && `Acceptance: ${acceptance}`,
    status !== "done" && evidenceText && `Next: ${evidenceText}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const verdict = TaskAttributes.safeParse(attributes);

  return {
    status,
    evidenceText,
    dropped,
    droppedCriteria: criteria.dropped,
    evidenceRef,
    attributes,
    body,
    verdict,
  };
}

/**
 * converts every row of one task table
 * @param table the legacy table
 * @param options document, context, history, and whether rows may be live
 * @returns live tasks and their evidence nodes, plus residue for every row that went elsewhere
 */
export function convertTaskTable(
  table: Table,
  options: TaskTableOptions,
): TaskTable {
  const { document, context, history, homeless, placed = new Set<string>() } = options;
  const repeats = repeatedRows(table, placed);
  const result: TaskTable = { tasks: [], evidence: [], residue: [], ids: new Set(table.rows.filter((row) => namedRow(row) && !repeats.has(row)).map(idOf)) };
  const canonical = new Set(table.rows.map(idOf).filter((id) => TASK_ID.test(id)));
  // the document the rows land in: a homeless row's criterion links start from the history document
  const from = homeless === undefined ? `${document.path}cx` : history.path;
  // an edge never decides a row's validity, so one pass finds the rows that become live;
  // a homeless canonical row always lands in history as `task-<id>`, typed or unverified, so its edges stay
  const live = new Set(
    homeless === undefined
      ? table.rows
          .filter(
            (row) =>
              !repeats.has(row) &&
              canonical.has(idOf(row)) &&
              rowAttributes(row, canonical, context, from).verdict.success,
          )
          .map(idOf)
      : canonical,
  );
  const scope: RowScope = { document, context, history, homeless, live, from, result };

  for (const row of table.rows) {
    if (repeats.has(row))
      history.raw({ start: row.line, end: row.line }, "off-grammar", `task ${idOf(row)} repeats task-${idOf(row)}, which names one task`, { facts: rowFacts(row) });
    else convertRow(row, scope);
  }

  return result;
}

/**
 * tells whether a row's id names a task; a placeholder such as `—` names none
 * @param row table row
 * @returns true when the id is not a placeholder
 */
function namedRow(row: TableRow): boolean {
  return !PLACEHOLDER.test(idOf(row));
}

/**
 * finds the rows that repeat an id an earlier row of this document placed
 * @param table the legacy table
 * @param placed ids earlier tables of the same document placed
 * @returns the repeating rows
 */
function repeatedRows(table: Table, placed: ReadonlySet<string>): Set<TableRow> {
  // D2: a row repeating an id an earlier row of this document placed names a task that already has its node, so it stays raw
  // a placeholder such as `—` names no task, so it never repeats one
  return new Set(
    table.rows.filter((row, index) => namedRow(row) && (placed.has(idOf(row)) || table.rows.findIndex((other) => idOf(other) === idOf(row)) < index)),
  );
}

/** what every row of one table shares while it is placed */
interface RowScope {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly history: HistoryBuilder;
  readonly homeless: string | undefined;
  /** ids of the rows that become live tasks */
  readonly live: ReadonlySet<string>;
  /** the document the rows land in */
  readonly from: string;
  /** the table's accumulating result */
  readonly result: TaskTable;
}

/** one non-repeating row, mapped and ready to place */
interface RowPlacement {
  readonly row: TableRow;
  readonly id: string;
  readonly span: Span;
  /** whether the id is off the task-id grammar (G3) */
  readonly offGrammar: boolean;
  /** why the row has no live home, when it has none */
  readonly why: string | undefined;
  readonly mapping: ReturnType<typeof rowAttributes>;
  readonly facts: readonly string[];
  readonly ref: string;
}

/**
 * places one non-repeating row as a live task, a typed history task, or an unverified history task
 * @param row table row
 * @param scope what every row of the table shares
 */
function convertRow(row: TableRow, scope: RowScope): void {
  const id = idOf(row);
  // a row whose id is off the task-id grammar (G3) has no live home, so only its properties decide unverified or raw
  const offGrammar = !TASK_ID.test(id);
  const mapping = rowAttributes(row, scope.live, scope.context, scope.from);
  const placement: RowPlacement = {
    row,
    id,
    span: { start: row.line, end: row.line },
    offGrammar,
    why: offGrammar ? `its id "${id}" is outside the task-id grammar (G3)` : scope.homeless,
    mapping,
    facts: rowFacts(row),
    ref: offGrammar ? `task-${headingSlug(id)}` : `task-${id}`,
  };
  const { verdict } = mapping;

  if (!verdict.success) placeUnverifiedTask(placement, scope, verdict.error.issues);
  else if (placement.why === undefined) placeLiveTask(placement, scope);
  else placeTypedHistoryTask(placement, scope);
}

/**
 * locates the retained legacy file a task's unbound evidence points at
 * @param scope what every row of the table shares
 * @returns the evidence locator
 */
function retainedLocator(scope: RowScope): { readonly uri: string; readonly hash: string } {
  return {
    uri: scope.context.retainedPath(scope.document.path),
    hash: scope.document.sha256,
  };
}

/**
 * adds a row the schema accepts as a live task, with its evidence node and the residue of what it dropped
 * @param placement the mapped row
 * @param scope what every row of the table shares
 */
function placeLiveTask(placement: RowPlacement, scope: RowScope): void {
  const { row, id } = placement;
  const { status, evidenceText, dropped, droppedCriteria, evidenceRef, attributes, body } = placement.mapping;
  const { document, result } = scope;

  result.tasks.push({
    type: "task",
    ref: `task-${id}`,
    attributes,
    ...(body && { body }),
  } as TaskInput);

  if (status === "done" && evidenceText) {
    const locator = retainedLocator(scope);

    result.evidence.push({
      type: "evidence",
      ref: evidenceRef,
      attributes: { summary: evidenceText, locator, inputs: [locator] },
    } as EvidenceInput);
    result.residue.push({
      path: document.path,
      locator: `L${row.line}`,
      reason: "unbound_evidence",
      detail: `task ${id}'s evidence was never bound to a revision or hash; ${evidenceRef} points at the retained legacy file`,
      facts: [`task:${id}~${normalize(evidenceText)}`],
    });
  }

  if (dropped.length)
    result.residue.push({
      path: document.path,
      locator: `L${row.line}`,
      reason: "invalid_value",
      detail: `task ${id} depends on ${dropped.join(", ")}, which are not live tasks; the cell stays in origin.original.dependsOn`,
      field: "dependsOn",
      values: dropped,
      facts: dropped.map((to) => `depends:task:${id}->task:${to}`),
    });

  if (droppedCriteria.length)
    result.residue.push({
      path: document.path,
      locator: `L${row.line}`,
      reason: "invalid_value",
      detail: `task ${id} accepts against ${droppedCriteria.join(", ")}, which the charter does not define; the cell stays in origin.original.acceptance`,
      field: "acceptance",
      values: droppedCriteria,
    });
}

/** the body, origin, and facts a history task node carries */
interface HistoryTaskOptions {
  readonly body?: string;
  readonly origin: Readonly<Record<string, unknown>>;
  readonly facts: readonly string[];
}

/**
 * builds a history task node's options: the row's body, its legacy id when off-grammar, and the original cells
 * @param placement the mapped row
 * @param origin the remapped attributes' origin, whose original cells the node keeps
 * @param origin.original the legacy cells the mapping changed
 * @returns the node options
 */
function historyOptions(placement: RowPlacement, origin: { readonly original?: object } | undefined): HistoryTaskOptions {
  const { body } = placement.mapping;

  return {
    ...(body && { body }),
    origin: {
      ...(placement.offGrammar && { legacyId: placement.id }),
      ...(origin?.original && { original: origin.original }),
    },
    facts: placement.facts,
  };
}

/**
 * keeps a row the schema accepts but no live document can hold as a typed history task, its evidence beside it
 * @param placement the mapped row
 * @param scope what every row of the table shares
 */
function placeTypedHistoryTask(placement: RowPlacement, scope: RowScope): void {
  const { row, id, span, why, ref } = placement;
  const { status, evidenceText, evidenceRef } = placement.mapping;
  const { context, history, homeless, live } = scope;
  // a valid row with no live home keeps its own type in history, its evidence beside it;
  // beside a live table its edges would point into the live document, so they stay in origin.original
  const { origin, ...typed } = rowAttributes(row, homeless === undefined ? new Set<string>() : live, context, history.path)
    .attributes as Record<string, unknown> & { origin?: { original?: object } };

  if (status === "done" && evidenceText) {
    const locator = retainedLocator(scope);

    history.node(
      span,
      "evidence",
      evidenceRef,
      { summary: evidenceText, locator, inputs: [locator] },
      `task ${id}'s evidence, never bound to a revision or hash, points at the retained legacy file`,
    );
  }

  history.node(span, "task", ref, typed, `task ${id} meets every task property, but ${why}; kept typed in history`, historyOptions(placement, origin));
}

/**
 * keeps a row the schema refuses as an unverified history task naming every unmet property
 * @param placement the mapped row
 * @param scope what every row of the table shares
 * @param issues the schema's issues with the row
 */
function placeUnverifiedTask(
  placement: RowPlacement,
  scope: RowScope,
  issues: ReadonlyArray<{ readonly path: readonly PropertyKey[] }>,
): void {
  const { row, id, span, why, ref } = placement;
  const { status, evidenceText } = placement.mapping;
  const { context, history, live } = scope;
  const unmet = [
    ...new Set(
      issues.map((issue) => String(issue.path[0] ?? "status")),
    ),
  ] as [string, ...string[]];

  // the history document sits elsewhere, so its criterion links are rebased onto it
  const { origin, ...rest } = rowAttributes(row, live, context, history.path)
    .attributes as Record<string, unknown> & {
    origin?: { original?: object };
  };
  // an unbound evidence cell is why a done task's `evidence` is unmet; it is kept as the text it was
  const unbound = status === "done" && evidenceText !== "";
  const unmetAll = (
    unbound && !unmet.includes("evidence") ? [...unmet, "evidence"] : unmet
  ) as [string, ...string[]];
  const relaxed = Object.fromEntries(
    Object.entries({
      ...rest,
      ...(unbound && { evidence: evidenceText }),
    }).filter(([, value]) => value !== undefined),
  );

  history.unverified(
    span,
    "task",
    ref,
    relaxed,
    unmetAll,
    `task ${id} refuses ${unmetAll.join(", ")}${why ? `, and ${why}` : ""}; kept unverified`,
    historyOptions(placement, origin),
  );
}

/**
 * collapses whitespace so evidence text compares across encodings
 * @param text evidence text
 * @returns the trimmed single-spaced text
 */
export function normalize(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * the comparable word of a status as written: leading marks off, lowercased, first word only
 * @param text the status text
 * @returns the word, or undefined for an empty status
 */
export function statusFact(text: string): string | undefined {
  return /^[\p{L}][\w-]*/u.exec(text.replace(/[`*]/g, "").replace(/^[^\p{L}]+/u, "").trim().toLowerCase())?.[0];
}

/**
 * scans legacy lines for task-table facts, independently of the reader: the
 * id, status, and edges of every row of a table {@link isTaskTable} accepts, so
 * an assumption or issue table of ids and statuses never reads as tasks
 * @param source legacy text
 * @returns ids, statuses, and edges
 */
export function legacyTaskFacts(
  source: string,
): Pick<ParityFacts, "ids" | "statuses" | "edges"> {
  const ids: string[] = [];
  const statuses: string[] = [];
  const edges: string[] = [];
  let columns: string[] | undefined;

  for (const line of source.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) {
      columns = undefined;
      continue;
    }

    const cells = tableCells(line);

    if (!columns) {
      // the converter tests a header's plain text, so code and emphasis marks never hide a task table here
      const header = cells.map((value) => value.replace(/[`*]/g, "").trim());

      columns = isTaskTable(header) ? header : [];
      continue;
    }

    if (!columns.length || /^:?-{2,}/.test(cells[0] ?? "")) continue;

    const id = (cells[0] ?? "")
      .replace(/[`*]/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .trim();
    const depends = cells[columns.indexOf("Depends on")] ?? "";
    const status = statusFact(cells[columns.indexOf("Status")] ?? "");

    ids.push(`task:${id}`);
    if (status) statuses.push(`task:${id}=${status}`);

    if (!PLACEHOLDER.test(depends))
      edges.push(
        ...depends
          .split(/,\s*/)
          .map(
            (to) =>
              `depends:task:${id}->task:${to.replace(/[`*]/g, "").trim()}`,
          ),
      );
  }

  return { ids, statuses, edges };
}
