/**
 * the extractors of the kinds whose content is rows (option-E G13): traps,
 * environment claims, unresolved questions, and plan revisions. A row whose
 * properties validate is a live node; a row whose legacy text lacks proof (a
 * verification time, evidence, an instant) is the same node type in the
 * unverified form in the file's history document
 */

import { posix } from "node:path";

import { actorLink, headingSlug, UNRECORDED, UNRECORDED_ACTOR } from "./coverage.ts";
import { instant, placeRow, rowInstant } from "./generic.ts";

import type { ApprovalOutput } from "../contract.ts";
import type { Span } from "../history.ts";
import type { ListItem, Section, Table, TableRow } from "../legacy-markdown.ts";
import type { Extraction } from "./generic.ts";

/** words a ref keeps from its row's text: enough to tell rows apart, short enough to read in a link */
const REF_WORDS = 6;

/** a cell that states nothing */
const EMPTY_CELL = /^(?:|-|–|—|n\/a|none)$/i;

/**
 * a ref no earlier row of the file took
 * @param prefix the type's ref prefix
 * @param text the row's leading text
 * @param taken refs already placed; the new ref is added
 * @returns `<prefix>-<slug>`, suffixed `-<n>` when the slug repeats
 */
function refOf(prefix: string, text: string, taken: Set<string>): string {
  const base = `${prefix}-${headingSlug(text).split("-").slice(0, REF_WORDS).join("-")}`;
  let ref = base;

  for (let suffix = 2; taken.has(ref); suffix++) ref = `${base}-${suffix}`;
  taken.add(ref);

  return ref;
}

/**
 * an item's own text on one line
 * @param item list item
 * @returns its inline Markdown with line breaks folded
 */
function oneLine(item: ListItem): string {
  return item.raw.replace(/\s*\n\s*/g, " ").trim();
}

/**
 * the verbatim lines of an item's nested items, which become the node's body
 * @param extraction the file's extraction
 * @param item list item
 * @returns the dedented lines, or undefined when the item nests nothing
 */
function nestedBody({ markdown }: Extraction, item: ListItem): string | undefined {
  const first = item.items[0];

  if (!first) return undefined;

  const lines = markdown.lines.slice(first.range.start - 1, item.range.end);
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => /^ */.exec(line)![0].length));

  return lines.map((line) => line.slice(indent)).join("\n").trim() || undefined;
}

/**
 * the top-level items no header or earlier extractor took
 * @param extraction the file's extraction
 * @returns the items in document order
 */
function rowItems({ markdown, coverage }: Extraction): ListItem[] {
  return markdown.lists.flatMap(({ items }) => items).filter((item) => !coverage.has(item.range.start));
}

/**
 * the deepest section holding a span
 * @param sections the file's sections, already flat in document order
 * @param span line span
 * @returns the section, or undefined above the first heading
 */
function sectionOf(sections: readonly Section[], span: Span): Section | undefined {
  return sections.findLast((section) => section.line < span.start && span.end <= section.range.end);
}

/**
 * the column of a table whose header matches
 * @param table the table
 * @param pattern header pattern
 * @returns the column index, or -1
 */
function column(table: Table, pattern: RegExp): number {
  return table.header.findIndex((cell) => pattern.test(cell.text.trim()));
}

/**
 * a table row's cell text, or undefined for a cell that states nothing
 * @param cells the row's cells
 * @param index column index
 * @returns the cell's inline Markdown
 */
function cell(cells: readonly { raw: string }[], index: number): string | undefined {
  const value = index < 0 ? undefined : cells[index]?.raw.trim();

  return value === undefined || EMPTY_CELL.test(value) ? undefined : value;
}

/**
 * marks a table's header and delimiter lines, whose column names the rows' properties replace
 * @param extraction the file's extraction
 * @param table the table
 */
function markHeader({ coverage }: Extraction, table: Table): void {
  coverage.mark(table.range.start, Math.min(table.range.start + 1, table.range.end));
}

/**
 * types `symptom → cause → action` bullets as traps
 * @param extraction the traps file's extraction
 */
export function traps(extraction: Extraction): void {
  const taken = new Set<string>();

  for (const item of rowItems(extraction)) {
    const [symptom = "", cause, ...action] = oneLine(item).split(/\s+→\s+/);
    const body = nestedBody(extraction, item);

    placeRow(
      extraction,
      {
        type: "trap",
        ref: refOf("trap", symptom, taken),
        span: item.range,
        attributes: () => ({ symptom, ...(cause && { cause }), ...(action.length && { action: action.join(" → ") }) }),
        ...(body && { body }),
      },
      "the legacy trap lacks",
    );
  }
}

/**
 * types bullets as environment claims, observed when their section's title says `(measured <time>)`
 * @param extraction the environment file's extraction
 */
export function environment(extraction: Extraction): void {
  const taken = new Set<string>();

  for (const item of rowItems(extraction)) {
    const title = sectionOf(extraction.markdown.sections, item.range)?.title ?? "";
    const measured = /\((?:measured|observed|as of)\s+([^)]+)\)/i.exec(title)?.[1]?.trim();
    const statement = oneLine(item);
    const body = nestedBody(extraction, item);
    const observed = measured === undefined ? undefined : rowInstant(measured);
    const observedAt = observed?.value;
    const original = { ...(observed?.day && { observedAt: observed.day }) };

    placeRow(
      extraction,
      {
        type: "claim",
        ref: refOf("env", statement, taken),
        span: item.range,
        attributes: () => ({ statement, ...(observedAt && { observedAt }) }),
        ...(body && { body }),
        ...(Object.keys(original).length && { origin: { original } }),
      },
      "the legacy claim lacks",
    );
  }
}

/** the column indexes of an unresolved-questions table; -1 for an absent column */
interface QuestionColumns {
  readonly id: number;
  readonly question: number;
  readonly options: number;
  readonly waiting: number;
}

/**
 * types the rows of an unresolved-questions table: `Qn` ids, the question with
 * any `— ANSWERED <time>: <answer>`, its options, and the time it began waiting
 * @param extraction the unresolved file's extraction
 */
export function unresolved(extraction: Extraction): void {
  const { markdown } = extraction;
  const taken = new Set<string>();

  for (const table of markdown.tables) {
    const columns: QuestionColumns = {
      id: column(table, /^id$/i),
      question: column(table, /question/i),
      options: column(table, /option/i),
      waiting: column(table, /waiting|since|raised|asked/i),
    };

    if (columns.question < 0) continue;

    // a `(user)` title names whom every question waits on
    const forUser = /\(user\)/i.test(sectionOf(markdown.sections, table.range)?.title ?? markdown.sections[0]?.title ?? "");

    markHeader(extraction, table);
    table.rows.forEach((row, index) => questionRow(extraction, { columns, row, index, taken, forUser }));
  }
}

/**
 * types one unresolved-questions row, or keeps a row repeating a taken ref raw in history
 * @param extraction the unresolved file's extraction
 * @param input the row and its table's context
 * @param input.columns the table's column indexes
 * @param input.row the legacy row
 * @param input.index the row's position, numbering a question without a `Qn` id
 * @param input.taken question refs already placed in this file
 * @param input.forUser whether the table's title says every question waits on the user
 */
function questionRow(
  extraction: Extraction,
  { columns, row, index, taken, forUser }: {
    readonly columns: QuestionColumns;
    readonly row: TableRow;
    readonly index: number;
    readonly taken: Set<string>;
    readonly forUser: boolean;
  },
): void {
  const span = { start: row.line, end: row.line };
  const legacyId = cell(row.cells, columns.id);
  const ref = `q-${/\d+/.exec(legacyId ?? "")?.[0] ?? index + 1}`;
  const [text = "", resolvedAt, answer] = (cell(row.cells, columns.question) ?? "").split(/\s+—\s+ANSWERED\s+([^:]+?):\s*/);
  const since = cell(row.cells, columns.waiting);
  const choices = cell(row.cells, columns.options);
  const dated = since !== undefined && /^`?\d{4}-\d{2}-\d{2}/.test(since);
  const waited = dated ? rowInstant(since) : undefined;
  const resolution = answer === undefined ? undefined : rowInstant(resolvedAt!.trim());
  const waitingSince = waited?.value;
  const resolved = resolution?.value;
  const original = {
    ...(choices && { options: choices }),
    ...(since && !dated && { waitingSince: since }),
    ...(waited?.day && { waitingSince: waited.day }),
    ...(resolution?.day && { resolvedAt: resolution.day }),
  };

  if (taken.has(ref)) {
    extraction.coverage.mark(row.line);
    extraction.history.raw(span, "off-grammar", `question ${legacyId ?? ref} repeats ${ref}, which names one question`);

    return;
  }
  taken.add(ref);
  if (!forUser) extraction.actors.push(UNRECORDED_ACTOR);
  placeRow(
    extraction,
    {
      type: "question",
      ref,
      span,
      attributes: (holder) => ({
        text: text.trim(),
        owner: actorLink(holder, forUser ? "owner" : UNRECORDED),
        ...(waitingSince && { waitingSince }),
        // the legacy format said a question waits on the user only by a `(user)` title, so its absence means it does not
        awaitingUser: forUser && answer === undefined,
        ...(answer !== undefined && { resolvedAt: resolved, answer: answer.trim() }),
      }),
      origin: {
        ...(legacyId && legacyId !== `Q${ref.slice(2)}` && { legacyId }),
        ...(Object.keys(original).length && { original }),
      },
    },
    "the legacy question lacks",
  );
}

/** one revision as the legacy file states it */
interface LegacyRevision {
  readonly ref: string;
  readonly span: Span;
  readonly at?: string;
  readonly what?: string;
  readonly why?: string;
  readonly specificationBase?: string;
  /** the words that approved it */
  readonly approval?: string;
  readonly body?: string;
  readonly original?: Readonly<Record<string, string>>;
}

/**
 * the revision ref a legacy label names: `Plan 2`, `Charter 3`, `revision 2 (plan)`, or a bare number for a plan
 * @param label legacy label
 * @returns `plan-<n>` or `charter-<n>`, or undefined when the label names no number
 */
function revisionRef(label: string): string | undefined {
  const named = /\b(plan|charter)\s+(?:revision\s*)?(\d+)/i.exec(label);
  const numbered = /\brevision\s*(\d+)\s*(?:\((plan|charter)\))?/i.exec(label) ?? /^\s*(\d+)\s*$/.exec(label);

  if (numbered && (!named || numbered.index < named.index)) return `${(numbered[2] ?? "plan").toLowerCase()}-${numbered[1]}`;

  return named ? `${named[1]!.toLowerCase()}-${named[2]}` : undefined;
}

/**
 * the first instant, else the first day, a text names
 * @param text legacy text
 * @returns the instant or the day as written
 */
function timeIn(text: string): string | undefined {
  return /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.exec(text)?.[0] ?? /\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
}

/**
 * revisions written as a table: one row per revision
 * @param extraction the revisions file's extraction
 * @param table the table
 * @returns the revisions
 */
function tableRevisions(extraction: Extraction, table: Table): LegacyRevision[] {
  const revision = column(table, /^revision$/i);
  const at = column(table, /^(?:approved|date|at|when)$/i);
  const approval = column(table, /^(?:approval|approver|approved by)$/i);
  const what = column(table, /what changed|^change|^what$/i);
  const why = column(table, /^(?:why|trigger|reason|source)$/i);
  const base = column(table, /spec/i);
  const used = new Set([revision, at, approval, what, why, base]);

  if (revision < 0) return [];

  markHeader(extraction, table);

  return table.rows.flatMap((row) => {
    const label = cell(row.cells, revision) ?? "";
    const ref = revisionRef(label);
    const time = cell(row.cells, at);
    const words = cell(row.cells, approval);
    const original = Object.fromEntries(
      table.header.flatMap((header, index) => {
        const value = cell(row.cells, index);

        return used.has(index) || !value ? [] : [[header.text.trim(), value]];
      }),
    );
    const specificationBase = cell(row.cells, base);

    if (!ref) return [];

    return [
      {
        ref,
        span: { start: row.line, end: row.line },
        ...(time && { at: time }),
        ...(cell(row.cells, what) && { what: cell(row.cells, what) }),
        ...(cell(row.cells, why) && { why: cell(row.cells, why) }),
        ...(specificationBase && { specificationBase }),
        ...(words && { approval: `${table.header[approval]!.text.trim()}: ${words}` }),
        // a label beyond `<kind> <n>` keeps its wording
        original: { ...original, ...(!/^\s*(?:(?:plan|charter)\s+)?\d+\s*$/i.test(label) && { revision: label }) },
      },
    ];
  });
}

/**
 * revisions written as `## Revision <n> — <day>` sections of `**Key**: value` bullets
 * @param extraction the revisions file's extraction
 * @param section the revision's section
 * @returns the revision, or undefined when the title names none
 */
function sectionRevision(extraction: Extraction, section: Section): LegacyRevision | undefined {
  const { markdown } = extraction;
  const ref = revisionRef(section.title);

  if (!ref) return undefined;

  const items = markdown.lists
    .filter(({ range }) => range.start > section.line && range.end <= section.range.end)
    .flatMap(({ items: listed }) => listed);
  const field = (pattern: RegExp): ListItem | undefined =>
    items.find((item) => pattern.test(/^\*\*([^*]+)\*\*/.exec(item.raw)?.[1]?.trim() ?? ""));
  const value = (item: ListItem | undefined): string | undefined => {
    if (!item) return undefined;

    const own = oneLine(item).replace(/^\*\*[^*]+\*\*\s*:?\s*/, "");

    return own || item.items.map(oneLine).join(" · ") || undefined;
  };
  const approver = field(/^(?:approver|approved by|approval)$/i);
  const at = timeIn(section.title);
  const what = value(field(/^(?:what changed|change|changes)$/i));
  const why = value(field(/^(?:why|trigger|reason)$/i));

  return {
    ref,
    span: { start: section.line, end: section.range.end },
    ...(at && { at }),
    ...(what && { what }),
    ...(why && { why }),
    ...(approver && { approval: oneLine(approver) }),
    body: markdown.lines.slice(section.line, section.range.end).join("\n").trim(),
  };
}

/**
 * a revision written as one bullet naming `revision <n>`
 * @param extraction the revisions file's extraction
 * @param item the bullet
 * @returns the revision, or undefined when the bullet names none
 */
function bulletRevision(extraction: Extraction, item: ListItem): LegacyRevision | undefined {
  const text = oneLine(item);
  const ref = /revision\s*\d+/i.test(text) ? revisionRef(text) : undefined;
  const at = timeIn(text);
  const body = nestedBody(extraction, item);

  if (!ref) return undefined;

  return {
    ref,
    span: item.range,
    ...(at && { at }),
    what: text,
    ...(/approv/i.test(text) && { approval: text }),
    ...(body && { body }),
  };
}

/**
 * the legacy approval a revision's approval words record, as a node for the stream's `approvals.mdcx`
 * @param extraction the revisions file's extraction
 * @param revision the revision
 * @returns the approval's ref
 */
function revisionApproval(extraction: Extraction, revision: LegacyRevision & { approval: string }): string {
  const { document, context } = extraction;
  const ref = `approval-revision-${revision.ref}`;
  const approvals = `${context.scope}/approvals.mdcx`;
  const subject = { uri: posix.relative(context.scope, document.path), hash: document.sha256 };
  const recordedAt = revision.at === undefined ? undefined : instant(revision.at);

  extraction.approvals.push({
    type: "approval",
    ref,
    attributes: {
      state: "legacy",
      subject,
      approver: actorLink(approvals, UNRECORDED),
      quote: revision.approval,
      ...(recordedAt && /^\d{4}-\d{2}-\d{2}T/.test(recordedAt) && { recordedAt }),
      origin: { source: subject, migratedAt: context.plannedAt, line: revision.span.start },
    },
  } as ApprovalOutput);
  extraction.actors.push(UNRECORDED_ACTOR);
  extraction.residue.push({
    path: document.path,
    locator: `L${revision.span.start}`,
    reason: "unmapped_field",
    detail: "the revision's approval words became a legacy approval node; the approver was never recorded",
    placement: { form: "approval", path: approvals, ref },
  });

  return ref;
}

/**
 * types plan and charter revisions in any of their legacy shapes: table rows,
 * `## Revision <n>` sections, or bullets naming `revision <n>`; each one's
 * approval words become a legacy approval its `approval` links
 * @param extraction the revisions file's extraction
 */
export function revisions(extraction: Extraction): void {
  const { markdown, history, coverage, context } = extraction;
  // `markdown.sections` already lists every heading, nested ones included
  const found = [
    ...markdown.tables.flatMap((table) => tableRevisions(extraction, table)),
    ...markdown.sections.flatMap((section) => (section.level > 1 && /revision/i.test(section.title) ? [sectionRevision(extraction, section)] : [])),
  ].filter((revision) => revision !== undefined);
  const inSection = (line: number): boolean => found.some(({ span }) => span.start <= line && line <= span.end);
  const bullets = rowItems(extraction)
    .filter((item) => !inSection(item.range.start))
    .map((item) => bulletRevision(extraction, item))
    .filter((revision) => revision !== undefined);
  const taken = new Set<string>();

  for (const revision of [...found, ...bullets].sort((a, b) => a.span.start - b.span.start)) {
    if (taken.has(revision.ref) || context.scope === "") {
      coverage.mark(revision.span.start, revision.span.end);
      history.raw(revision.span, "off-grammar", `revision ${revision.ref} ${context.scope === "" ? "has no stream to hold its approval" : "repeats a revision the file already names"}`, {
        facts: [`revision:${/\d+$/.exec(revision.ref)![0]}`],
      });
      continue;
    }
    taken.add(revision.ref);

    const approval = revision.approval === undefined ? undefined : revisionApproval(extraction, { ...revision, approval: revision.approval });
    const approvals = `${context.scope}/approvals.mdcx`;
    const dated = revision.at === undefined ? undefined : rowInstant(revision.at);
    const at = dated?.value;
    const original = { ...revision.original, ...(dated?.day && { at: dated.day }) };

    placeRow(
      extraction,
      {
        type: "revision",
        ref: revision.ref,
        span: revision.span,
        attributes: (holder) => ({
          ...(at && { at }),
          ...(revision.what && { what: revision.what }),
          ...(revision.why && { why: revision.why }),
          ...(approval && { approval: `${posix.relative(posix.dirname(holder), approvals)}#${approval}` }),
          ...(revision.specificationBase && { specificationBase: revision.specificationBase }),
        }),
        ...(revision.body && { body: revision.body }),
        ...(Object.keys(original).length && { origin: { original } }),
      },
      "the legacy revision lacks",
    );
  }
}
