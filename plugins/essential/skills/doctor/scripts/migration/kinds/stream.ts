/**
 * the stream migration (option E): `works/<id>/state.md` and its
 * `state/<name>.md` children. The header and the task table become the live
 * stream document; content with no live home goes to the file's history
 * document. A file whose header the schema refuses (a phase outside `Phase`, a
 * child without `State revision`) yields history only: the header as an
 * unverified stream node, and its tasks and prose in their own types. Files
 * under `state/` that declare no `State role` (sync receipts, PR monitors,
 * direction notes) have no live kind and yield history only: sync and PR rows as
 * unverified sync runs and pull-request checks, direction sections as direction
 * nodes.
 */

import { entitiesOf } from "../../../../../scripts/state-codec.ts";
import { STATE_DOCUMENTS } from "../../../../../scripts/state-model.ts";
import { HistoryBuilder, legacyTime } from "../history.ts";
import { metadataOf, readLegacyMarkdown } from "../legacy-markdown.ts";
import {
  actorLink,
  Coverage,
  headingSlug,
  notMarkdown,
  rootOrigin,
  sectionText,
  UNRECORDED,
  UNRECORDED_ACTOR,
} from "./coverage.ts";
import { convertTaskTable, isTaskTable, legacyTaskFacts, statusFact } from "./tasks.ts";

import type { EntityBlockInput, ProseBlock } from "../../../../../scripts/state-codec.ts";
import type {
  Conversion,
  ConvertContext,
  KindMigration,
  LegacyDocument,
  ParityFacts,
  Residue,
} from "../contract.ts";
import type { Span } from "../history.ts";
import type { LegacyMarkdown, MetadataEntry, TableRow as Row } from "../legacy-markdown.ts";

type StreamBlock = ProseBlock | EntityBlockInput<"stream">;

const ROOT_SCHEMA = STATE_DOCUMENTS.stream.nodes["state:stream"].attributes;

/** a git hash or jj change id, as `Revision` spells one */
const REVISION_TOKEN = /\b(?:[0-9a-f]{7,64}|[k-z]{8,32})\b/g;

/** header keys that link to a sibling document or summarize the task graph: the layout and `dependsOn` recompute them */
const RECOMPUTED_KEYS = new Set([
  "charter",
  "current focus",
  "journal",
  "plan source",
  "plan",
  "coordinator",
  "discovery",
  "revisions",
  "state",
  "parent",
  "topology",
  "overall graph",
  "local graph",
  "local graphs",
]);

/** text a header value spells to say it holds nothing */
const PLACEHOLDER = /^(?:none\.?|—|-|n\/a)$/i;

/** the `## <heading>` sections of a root whose prose has a live home */
const PROSE_SECTIONS: readonly {
  readonly title: RegExp;
  readonly block: (text: string) => EntityBlockInput<"stream">;
}[] = [
  { title: /^context$/i, block: (body) => ({ type: "preamble", ref: "preamble-context", attributes: {}, body }) },
  {
    title: /^decisions$/i,
    block: (body) => ({ type: "note", ref: "note-decisions", attributes: { topic: "decision" }, body }),
  },
  {
    title: /^dependencies/i,
    block: (body) => ({ type: "note", ref: "note-dependencies", attributes: { topic: "dependency" }, body }),
  },
  {
    title: /^evidence/i,
    block: (body) => ({ type: "note", ref: "note-evidence", attributes: { topic: "evidence" }, body }),
  },
];

/** a direction-adjustment heading: `<task ids> — <topic> (<date>[, …])` */
const DIRECTION_HEADING = /^(.+?)\s+[—–-]\s+(.+?)\s*\((\d{4}-\d{2}-\d{2})(?:[,;][^)]*)?\)\s*$/;

/** the header a legacy stream file declares, mapped onto root attributes */
interface Header {
  readonly attributes: Record<string, unknown>;
  /** legacy values the mapping changed */
  readonly original: Record<string, string>;
  /** entries kept out of the attributes, with the raw reason each takes */
  readonly unmapped: readonly { entry: MetadataEntry; reason: "recomputed-field" | "unmapped-field" }[];
}

/** legacy stage words the board mapped onto `Phase`; the word itself stays in `origin.original.phase`, and `parked` has no mapping, so it stays a plan item */
const STAGE_WORDS: Readonly<Record<string, string>> = {
  running: "working",
  executing: "working",
  discovering: "planned",
  published: "reviewing",
};

/**
 * reads a positive integer the header states, possibly followed by prose
 * @param value header value
 * @returns the integer, or the value unchanged when it opens with none
 */
function integer(value: string): number | string {
  const match = /^(\d+)\b/.exec(value);

  return match ? Number(match[1]) : value;
}

/** header keys whose value is the attribute's value as written, by lowercase key */
const DIRECT_FIELDS: ReadonlyMap<string, string> = new Map([
  ["state role", "role"],
  ["work id", "workId"],
  ["updated", "updated"],
  ["sync state", "syncState"],
  ["review state", "reviewState"],
  ["next owner", "nextOwner"],
  ["next action", "nextAction"],
  ["continuation intent", "continuationIntent"],
]);

/** the header mapping's accumulators, which each field extends */
interface HeaderMapping {
  readonly attributes: Record<string, unknown>;
  readonly original: Record<string, string>;
  readonly unmapped: Header["unmapped"][number][];
}

/**
 * maps the leading `- Key: value` entries onto the stream root's attributes
 * @param markdown the read file
 * @returns attributes as written (the schema judges them), changed legacy values, and entries with no attribute
 */
function headerOf(markdown: LegacyMarkdown): Header {
  const mapping: HeaderMapping = { attributes: { schema: "essential.state/v1" }, original: {}, unmapped: [] };

  for (const entry of markdown.metadata) mapStreamField(entry, markdown, mapping);

  return mapping;
}

/**
 * sets one attribute, keeping the legacy text in `origin.original` when the value changed it
 * @param mapping the header mapping's accumulators
 * @param name the attribute
 * @param value the attribute value
 * @param legacy the legacy text
 */
function setField(mapping: HeaderMapping, name: string, value: unknown, legacy: string): void {
  mapping.attributes[name] = value;

  if (String(value) !== legacy) mapping.original[name] = legacy;
}

/**
 * keeps a field the schema has no property for under its old name (lead change 1); an empty one has no value to keep, so it stays raw
 * @param mapping the header mapping's accumulators
 * @param entry the header field
 */
function keepOriginal(mapping: HeaderMapping, entry: MetadataEntry): void {
  const text = (entry.value || entry.raw).trim();

  if (text) mapping.original[entry.key.replace(/\*/g, "").trim()] = text;
  else mapping.unmapped.push({ entry, reason: "unmapped-field" });
}

/**
 * maps one header field onto a stream attribute, keeps it under its old name, or leaves it unmapped
 * @param entry the header field
 * @param markdown the read file
 * @param mapping the header mapping's accumulators
 */
function mapStreamField(entry: MetadataEntry, markdown: LegacyMarkdown, mapping: HeaderMapping): void {
  const key = entry.key.replace(/\*/g, "").trim();
  const value = entry.value;
  const direct = DIRECT_FIELDS.get(key.toLowerCase());

  if (direct) {
    setField(mapping, direct, value, value);

    return;
  }

  switch (key.toLowerCase()) {
    case "phase":
      // option-E Q1: a parked stream migrates into archive/<id>, where it is archived
      setField(
        mapping,
        "phase",
        value.toLowerCase() === "parked" && markdown.path.startsWith("archive/") ? "archived" : (STAGE_WORDS[value.toLowerCase()] ?? value),
        value,
      );
      break;
    case "plan revision":
      setField(mapping, "planRevision", integer(value), value);
      break;
    case "state revision":
      setField(mapping, "stateRevision", integer(value), value);
      break;
    case "blocked on":
      if (!PLACEHOLDER.test(value)) setField(mapping, "blockedOn", value, value);
      else mapping.original.blockedOn = value;
      break;
    case "parent task":
      setField(mapping, "parentTask", `task-${value}`, value);
      break;
    case "written under":
    case "repository revision":
      mapRevisionField(entry, key.toLowerCase() === "written under" ? "writtenUnder" : "repositoryRevision", mapping);
      break;
    default:
      if (RECOMPUTED_KEYS.has(key.toLowerCase())) mapping.unmapped.push({ entry, reason: "recomputed-field" });
      else keepOriginal(mapping, entry);
  }
}

/**
 * maps a revision field: only one revision token names the revision; prose around it stays in origin.original
 * @param entry the header field
 * @param name `writtenUnder` or `repositoryRevision`
 * @param mapping the header mapping's accumulators
 */
function mapRevisionField(entry: MetadataEntry, name: "writtenUnder" | "repositoryRevision", mapping: HeaderMapping): void {
  const value = entry.value;
  const tokens = value.match(REVISION_TOKEN) ?? [];

  if (tokens.length === 1) setField(mapping, name, tokens[0], value);
  else if (name === "writtenUnder") setField(mapping, name, value, value);
  else keepOriginal(mapping, entry);
}

/**
 * places the header entries with no attribute as raw nodes
 * @param header mapped header
 * @param history the file's history
 * @param coverage line bookkeeping
 */
function placeUnmapped(header: Header, history: HistoryBuilder, coverage: Coverage): void {
  for (const { entry, reason } of header.unmapped) {
    history.raw(
      { start: entry.line, end: entry.line },
      reason,
      reason === "recomputed-field"
        ? `header "${entry.key}" names a sibling document or graph summary the layout and task edges recompute`
        : `header "${entry.key}" has no stream attribute`,
      { intended: "stream", fields: { [entry.key]: entry.value || entry.raw || "(empty)" } },
    );
    coverage.mark(entry.line);
  }
}

/** one typed stream entity and the legacy lines it came from */
interface PlacedBlock {
  readonly block: Extract<StreamBlock, { readonly type: string }>;
  readonly span: Span;
}

/**
 * types a stream file's prose: the lead notice, the known prose sections, the
 * completion, and every other level-2 section as a preamble holding its lines
 * no earlier step placed; the status section is a raw recomputed field. Task
 * tables must be placed first, so their lines are not repeated in a preamble
 * @param markdown the read file
 * @param history the file's history
 * @param coverage line bookkeeping
 * @returns the typed entities with their spans, in file order
 */
function streamBody(markdown: LegacyMarkdown, history: HistoryBuilder, coverage: Coverage): PlacedBlock[] {
  const placed: PlacedBlock[] = [];
  const refs = new Set<string>();
  const title = markdown.sections.find((section) => section.level === 1);
  const firstSection = markdown.sections.find((section) => section.level === 2)?.line ?? markdown.lines.length + 1;
  const lead = markdown.lines
    .map((text, index) => ({ text, line: index + 1 }))
    .filter(({ line, text }) => line > (title?.line ?? 0) && line < firstSection && text.trim() !== "" && !coverage.has(line))
    .filter(({ line }) => !markdown.metadata.some((entry) => entry.line === line));

  if (lead.length) {
    placed.push({
      block: { type: "preamble", ref: "preamble-notice", attributes: {}, body: lead.map(({ text }) => text).join("\n") },
      span: { start: lead[0]!.line, end: lead.at(-1)!.line },
    });
    refs.add("preamble-notice");
    for (const { line } of lead) coverage.mark(line);
  }

  for (const section of markdown.sections.filter((candidate) => candidate.level === 2)) {
    const prose = PROSE_SECTIONS.find(({ title: pattern }) => pattern.test(section.title));
    const span = { start: section.line, end: section.range.end };
    // lines an earlier step placed (a task table, a ledger) are not repeated
    const body = markdown.lines
      .slice(section.line, section.range.end)
      .filter((_, index) => !coverage.has(section.line + 1 + index))
      .join("\n")
      .trim();

    if (prose && body) {
      const block = prose.block(body) as PlacedBlock["block"];

      placed.push({ block, span });
      refs.add(block.ref);
    } else if (prose) {
      // nothing is left once the section's tables are placed
    } else if (/^completion/i.test(section.title)) {
      placed.push({
        block: { type: "completion", ref: "completion", attributes: { state: "legacy", quote: sectionText(markdown, section) } } as PlacedBlock["block"],
        span,
      });
    } else if (/^status$/i.test(section.title)) {
      history.raw(span, "recomputed-field", "the status section's topology and graph summary are recomputed from task edges", {
        intended: "stream",
      });
    } else {
      let ref = `preamble-${headingSlug(section.title)}`;

      for (let suffix = 2; refs.has(ref); suffix += 1) ref = `preamble-${headingSlug(section.title)}-${suffix}`;

      if (body) {
        refs.add(ref);
        placed.push({ block: { type: "preamble", ref, attributes: {}, body }, span });
      }
    }
    coverage.mark(section.range.start, section.range.end);
  }

  return placed;
}

/**
 * types a stream file's prose into its history, for a file whose header the schema refuses
 * @param markdown the read file
 * @param history the file's history
 * @param coverage line bookkeeping
 * @param why why the content has no live stream
 */
export function placeStreamBody(markdown: LegacyMarkdown, history: HistoryBuilder, coverage: Coverage, why: string): void {
  for (const { block, span } of streamBody(markdown, history, coverage))
    history.node(span, block.type, block.ref, block.attributes as Record<string, unknown>, `stream ${block.type} kept typed in history because ${why}`, {
      ...("body" in block && block.body && { body: block.body }),
    });
}

/**
 * converts the file's task tables in order, each table's IDs reserved against the next
 * @param input everything the conversion needs
 * @param input.document the legacy file
 * @param input.context the scope's converter context
 * @param input.markdown the read file
 * @param input.history the file's history
 * @param input.coverage line bookkeeping
 * @returns the evidence and task blocks, and the residue the tables left
 */
function convertTaskTables(input: {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly markdown: LegacyMarkdown;
  readonly history: HistoryBuilder;
  readonly coverage: Coverage;
}): { readonly blocks: StreamBlock[]; readonly residue: Residue[] } {
  const { document, context, markdown, history, coverage } = input;
  const blocks: StreamBlock[] = [];
  const residue: Residue[] = [];
  let placed: ReadonlySet<string> = new Set();

  for (const table of markdown.tables.filter((candidate) => isTaskTable(candidate.header.map(({ text }) => text)))) {
    const converted = convertTaskTable(table, { document, context, history, placed });

    placed = new Set([...placed, ...converted.ids]);
    blocks.push(...converted.evidence, ...converted.tasks);
    residue.push(...converted.residue);
    coverage.mark(table.range.start, table.range.end);
  }

  return { blocks, residue };
}

/**
 * the completion block an archived stream needs when its body has none; a parked stream archived by the migration has only its phase words to quote
 * @param markdown the read file
 * @param header the mapped header
 * @param blocks the stream blocks placed so far
 * @returns the legacy completion block, or nothing
 */
function legacyCompletion(markdown: LegacyMarkdown, header: Header, blocks: readonly StreamBlock[]): StreamBlock[] {
  const phase = markdown.metadata.find((entry) => /^phase$/i.test(entry.key.replace(/\*/g, "").trim()));

  if (header.attributes.phase !== "archived" || !phase || blocks.some((block) => "type" in block && block.type === "completion"))
    return [];

  return [
    {
      type: "completion",
      ref: "completion",
      attributes: { state: "legacy", quote: `${phase.key}: ${phase.raw}`, origin: { line: phase.line } },
    } as StreamBlock,
  ];
}

/**
 * the conversion of a stream file whose header the schema accepts
 * @param input everything the conversion needs
 * @param input.document the legacy file
 * @param input.context the scope's converter context
 * @param input.markdown the read file
 * @param input.header the mapped header
 * @param input.history the file's history
 * @param input.coverage line bookkeeping
 * @returns the converted live stream with its history
 */
function convertLive(input: {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly markdown: LegacyMarkdown;
  readonly header: Header;
  readonly history: HistoryBuilder;
  readonly coverage: Coverage;
}): Conversion<"stream"> {
  const { document, context, markdown, header, history, coverage } = input;
  const blocks: StreamBlock[] = [];
  const residue: Residue[] = [];
  const title = markdown.sections.find((section) => section.level === 1);

  if (title) {
    blocks.push({ prose: markdown.lines[title.line - 1]!.trim() });
    coverage.mark(title.line);
  }

  for (const entry of markdown.metadata) coverage.mark(entry.line);
  placeUnmapped(header, history, coverage);

  const tables = convertTaskTables({ document, context, markdown, history, coverage });

  residue.push(...tables.residue);
  for (const { block, span } of streamBody(markdown, history, coverage))
    blocks.push(
      block.type === "completion"
        ? ({ ...block, attributes: { ...block.attributes, origin: { line: span.start } } } as StreamBlock)
        : block,
    );
  blocks.push(...tables.blocks);
  blocks.push(...legacyCompletion(markdown, header, blocks));

  coverage.rawRest(history, "unmapped-section", "stream content with no stream attribute or entity");

  const output = history.build();
  return {
    status: "converted",
    kind: "stream",
    input: {
      attributes: {
        ...header.attributes,
        origin: rootOrigin(document, context.plannedAt, header.original),
      } as never,
      blocks,
    },
    residue: [...residue, ...history.residue],
    ...(output && { history: output }),
  };
}

/**
 * places a stream header the schema refuses as an unverified stream node, its
 * unmapped entries as raw nodes, and its task tables as homeless tasks
 * @param input everything the placement needs
 * @param input.document the legacy file
 * @param input.context the scope's converter context
 * @param input.markdown the read file
 * @param input.history the file's history
 * @param input.coverage line bookkeeping
 * @returns why the content has no live stream, for the raw nodes the caller places next
 */
export function placeStreamHistory(input: {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly markdown: LegacyMarkdown;
  readonly history: HistoryBuilder;
  readonly coverage: Coverage;
}): string {
  const { document, context, markdown, history, coverage } = input;
  const header = headerOf(markdown);
  const verdict = ROOT_SCHEMA.safeParse(header.attributes);
  const unmet = verdict.success
    ? undefined
    : ([...new Set(verdict.error.issues.map((issue) => String(issue.path[0] ?? "role")))] as [string, ...string[]]);
  const role = String(header.attributes.role ?? "root");
  const why = unmet
    ? `the ${role} stream header refuses ${unmet.join(", ")}`
    : `the ${role} stream header sits in a file of another kind`;
  const first = markdown.metadata[0]?.line ?? 1;
  const last = markdown.metadata.at(-1)?.line ?? first;
  const workId = String(header.attributes.workId ?? "");
  const { schema: _schema, ...attributes } = header.attributes;

  const title = markdown.sections.find((section) => section.level === 1);

  // the file's title names the stream, so the unverified stream node carries it as its body
  if (markdown.metadata.length > 0 && unmet) {
    if (title) coverage.mark(title.line);
    history.unverified(
      { start: Math.min(title?.line ?? first, first), end: last },
      "stream",
      `stream-${/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(workId) ? workId : "root"}`,
      attributes,
      unmet,
      `${why}; the header is kept unverified`,
      {
        origin: Object.keys(header.original).length ? { original: header.original } : {},
        ...(title && { body: title.title }),
      },
    );
  }
  else if (markdown.metadata.length > 0)
    history.raw({ start: first, end: last }, "unmapped-section", why, { intended: "stream" });
  for (const entry of markdown.metadata) coverage.mark(entry.line);
  placeUnmapped(header, history, coverage);

  let placed: ReadonlySet<string> = new Set();

  for (const table of markdown.tables.filter((candidate) => isTaskTable(candidate.header.map(({ text }) => text)))) {
    placed = new Set([...placed, ...convertTaskTable(table, { document, context, history, homeless: why, placed }).ids]);
    coverage.mark(table.range.start, table.range.end);
  }

  return why;
}

/**
 * the cells of a legacy row by column, as text and as written
 * @param columns header cells
 * @param row the row
 * @returns column → rendered text, and column → raw Markdown for cells that differ from their text
 */
function cellsOf(columns: readonly string[], row: Row): { text: Record<string, string>; raw: Record<string, string> } {
  const text: Record<string, string> = {};
  const raw: Record<string, string> = {};

  columns.forEach((column, index) => {
    const cell = row.cells[index];
    const value = cell?.text.trim() ?? "";

    if (value === "") return;
    text[column] = value;
    if (cell!.raw.trim() !== value) raw[column] = cell!.raw.trim();
  });

  return { text, raw };
}

/**
 * places a sync receipt row as an unverified sync run: the receipt records a
 * delivery, never a status transition, so `from` and `to` stay unmet
 * @param columns header cells (`At | Reference | System | … | Result | …`)
 * @param row the row
 * @param history the file's history
 */
function placeSyncRow(columns: readonly string[], row: Row, history: HistoryBuilder): void {
  const { text, raw } = cellsOf(columns, row);
  const time = legacyTime(text.At ?? "");
  const exact = time !== undefined && time.atPrecision === undefined;
  const mapped = { At: "at", Reference: "item", System: "system", Result: "outcome" } as const;
  const attributes = Object.fromEntries(
    Object.entries(mapped).flatMap(([column, name]) => (text[column] ? [[name, text[column]]] : [])),
  );
  const unmet = [
    "from",
    "to",
    ...(exact ? [] : ["at"]),
    ...(["system", "item", "outcome"] as const).filter((name) => attributes[name] === undefined),
  ] as [string, ...string[]];
  const original = {
    ...Object.fromEntries(Object.entries(text).filter(([column]) => !(column in mapped))),
    ...raw,
  };

  history.unverified(
    { start: row.line, end: row.line },
    "sync-run",
    `sync-${row.line}`,
    attributes,
    unmet,
    `sync receipt row records a delivery, not a status transition, so it lacks ${unmet.join(", ")}; kept unverified`,
    { origin: Object.keys(original).length ? { original } : {} },
  );
}

/**
 * places a PR monitor row as an unverified pull-request check: the row sums
 * every check of the pull request, so no single check, conclusion, url, or
 * observation time exists; the CI summary is kept as the unmet conclusion
 * @param columns header cells (`PR | … | CI | …`)
 * @param row the row
 * @param history the file's history
 */
function placePullRequestRow(columns: readonly string[], row: Row, history: HistoryBuilder): void {
  const { text, raw } = cellsOf(columns, row);
  const number = /#(\d+)\b/.exec(text.PR ?? "")?.[1];
  const ci = columns.find((column) => /^(last )?ci$/i.test(column));
  const attributes = {
    ...(number ? { pullRequest: Number(number) } : text.PR ? { pullRequest: text.PR } : {}),
    ...(ci && text[ci] ? { conclusion: text[ci] } : {}),
  };
  const unmet: [string, ...string[]] = ["check", "conclusion", "url", "observedAt", ...(number ? [] : ["pullRequest"])];
  const original = {
    ...Object.fromEntries(Object.entries(text).filter(([column]) => column !== "PR" && column !== ci)),
    ...raw,
  };

  history.unverified(
    { start: row.line, end: row.line },
    "pr-check",
    `check-${number ?? "row"}-${row.line}`,
    attributes,
    unmet,
    `PR monitor row sums every check, so it lacks ${unmet.join(", ")}; kept unverified`,
    { origin: Object.keys(original).length ? { original } : {} },
  );
}

/**
 * the history-only conversion of a file under `state/` that declares no `State role`
 * @param document the legacy file
 * @param markdown the read file
 * @param history the file's history
 * @param coverage line bookkeeping
 * @returns the unconvertible conversion with the file's history and the actor its directions link
 */
function convertAdHoc(
  document: LegacyDocument,
  markdown: LegacyMarkdown,
  history: HistoryBuilder,
  coverage: Coverage,
): Conversion<"stream"> {
  let directions = 0;

  for (const table of markdown.tables) {
    const columns = table.header.map(({ text }) => text);
    const place = columns[0] === "At" ? placeSyncRow : columns[0] === "PR" ? placePullRequestRow : undefined;

    if (!place) continue;

    for (const row of table.rows) place(columns, row, history);
    coverage.mark(table.range.start, table.range.end);
  }

  for (const section of markdown.sections.filter((candidate) => candidate.level === 2)) {
    const match = DIRECTION_HEADING.exec(section.title);

    if (!match || !/direction/i.test(document.path)) continue;

    history.node(
      section.range,
      "direction",
      `direction-${section.line}`,
      {
        topic: match[2]!.trim(),
        by: actorLink(history.path, UNRECORDED),
        at: match[3],
        atPrecision: "day",
      },
      "direction adjustment section; the legacy text names no one who gave it",
      { body: `Applies to: ${match[1]!.trim()}\n\n${sectionText(markdown, section)}` },
    );
    coverage.mark(section.range.start, section.range.end);
    directions += 1;
  }

  const title = markdown.sections.find((section) => section.level === 1);

  if (title) {
    history.title(title.title);
    coverage.mark(title.line);
  }

  placeStreamBody(markdown, history, coverage, "the file declares no State role, so it has no live document");
  coverage.preambleRest(history, "free prose of notes under state/, kept as a preamble");

  return {
    status: "unconvertible",
    residue: history.residue,
    ...withHistory(history),
    ...(directions && { actors: [UNRECORDED_ACTOR] }),
  };
}

/**
 * the history output of a builder, when it holds any node
 * @param history the builder
 * @returns `{history}` or nothing
 */
export function withHistory(history: HistoryBuilder): { history?: ReturnType<HistoryBuilder["build"]> & object } {
  const output = history.build();

  return output ? { history: output } : {};
}

/**
 * converts one legacy stream file
 * @param document the legacy file
 * @param context the scope's converter context
 * @returns the live stream with its history, or history only
 */
function convert(document: LegacyDocument, context: ConvertContext): Conversion<"stream"> {
  const refused = notMarkdown(document);

  if (refused) return refused;

  const markdown = readLegacyMarkdown(document);
  const header = headerOf(markdown);
  const workId = /^(?:works|archive)\/([^/]+)\//.exec(document.path)?.[1];
  const history = new HistoryBuilder(document, context, workId);
  const coverage = new Coverage(markdown);

  if (metadataOf(markdown, "State role") === undefined && /\/state\/[^/]+\.md$/.test(document.path))
    return convertAdHoc(document, markdown, history, coverage);

  const verdict = ROOT_SCHEMA.safeParse(header.attributes);

  if (!verdict.success) {
    const why = placeStreamHistory({ document, context, markdown, history, coverage });

    placeStreamBody(markdown, history, coverage, why);
    coverage.rawRest(history, "unmapped-section", `stream text no node type fits; ${why}`);

    return { status: "unconvertible", residue: history.residue, ...withHistory(history) };
  }

  return convertLive({ document, context, markdown, header, history, coverage });
}

/**
 * the task ids and edges of a decoded stream document
 * @param document decoded stream
 * @returns ids and edges in the parity vocabulary
 */
function convertedFacts(document: Parameters<KindMigration<"stream">["convertedFacts"]>[0]): ParityFacts {
  const tasks = entitiesOf(document, "task");

  return {
    ids: tasks.map(({ ref }) => `task:${ref.slice("task-".length)}`),
    // the status as written: a legacy spelling the schema renamed stays in `origin.original.status`
    statuses: tasks.flatMap(({ ref, attributes }) => {
      const written = (attributes as { readonly origin?: { readonly original?: { readonly status?: unknown } } }).origin?.original?.status;
      const word = statusFact(typeof written === "string" ? written : String(attributes.status));

      return word ? [`task:${ref.slice("task-".length)}=${word}`] : [];
    }),
    edges: tasks.flatMap(({ ref, attributes }) =>
      attributes.dependsOn.map((to) => `depends:task:${ref.slice("task-".length)}->task:${to.slice("task-".length)}`),
    ),
    evidence: [],
    links: [],
  };
}

/** the stream's migration */
export const streamMigration: KindMigration<"stream"> = {
  kind: "stream",
  convert,
  legacyFacts: (document) => ({ ...legacyTaskFacts(document.source), evidence: [], links: [] }),
  convertedFacts,
};
