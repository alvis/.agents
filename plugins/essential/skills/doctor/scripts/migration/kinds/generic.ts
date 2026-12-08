/**
 * the header-and-prose migration every kind without its own converter shares
 * (option E): the leading `- Key: value` list (or YAML front matter) maps onto
 * the root's attributes through a per-kind field table, a field with no
 * property keeps its value in `origin.original` under its old name, a field
 * that only links sibling documents is navigation the layout recomputes and
 * stays raw, a kind's own extractor types the entities it recognizes, and
 * every other line stays in the live document as verbatim prose. A root the
 * schema refuses yields history only: the header as the unverified root, the
 * entities in their normal form, and the prose as preambles.
 */

import { posix } from "node:path";

import { STATE_DOCUMENTS } from "../../../../../scripts/state-model.ts";
import { HistoryBuilder } from "../history.ts";
import { readLegacyMarkdown } from "../legacy-markdown.ts";
import { Coverage, headingSlug, notMarkdown, rootOrigin } from "./coverage.ts";
import { convertedRowIds } from "./row-facts.ts";

import type { DecodedDocument, ProseBlock } from "../../../../../scripts/state-codec.ts";
import type { DocumentKind } from "../../../../../scripts/state-model.ts";
import type {
  ApprovalOutput,
  ActorOutput,
  Conversion,
  ConvertContext,
  KindMigration,
  LegacyDocument,
  ParityFacts,
  Residue,
  SideOutputs,
} from "../contract.ts";
import type { Span } from "../history.ts";
import type { LegacyMarkdown, MetadataEntry } from "../legacy-markdown.ts";

/** how one legacy header field maps onto a root attribute */
export interface FieldRule {
  /** the root attribute */
  readonly name: string;
  /** the attribute value from the field's text; the text itself when absent */
  readonly value?: (text: string) => unknown;
}

/** one typed entity an extractor recognized, with the legacy lines it came from */
export interface PlacedEntity {
  readonly type: string;
  readonly ref: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly body?: string;
  readonly span: Span;
  /** parity facts the entity accounts for */
  readonly facts?: readonly string[];
  /** the typed row it came from, whose links a history document re-resolves */
  readonly row?: Row;
}

/** what an extractor reads and writes */
export interface Extraction {
  readonly kind: DocumentKind;
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly markdown: LegacyMarkdown;
  readonly coverage: Coverage;
  /** root attributes as mapped so far; an extractor may add to them */
  readonly attributes: Record<string, unknown>;
  /** legacy values the mapping changed or had no property for */
  readonly original: Record<string, string>;
  readonly entities: PlacedEntity[];
  readonly approvals: ApprovalOutput[];
  readonly actors: ActorOutput[];
  /** residue the extractor books beyond the placed nodes */
  readonly residue: Residue[];
  /** the file's history document, which holds rows whose proof the legacy text lacks */
  readonly history: HistoryBuilder;
}

/** one legacy row an extractor typed */
export interface Row {
  readonly type: string;
  readonly ref: string;
  readonly span: Span;
  /** the row's properties as seen from the document that holds it, whose path relative links start from */
  readonly attributes: (holder: string) => Readonly<Record<string, unknown>>;
  readonly body?: string;
  /** origin fields beyond the line: the legacy id, the original wording */
  readonly origin?: Readonly<Record<string, unknown>>;
}

/** a node schema as the extractor checks it */
interface NodeSchema {
  readonly safeParse: (value: unknown) => { success: boolean; error?: { issues: readonly { path: readonly PropertyKey[] }[] } };
  readonly options?: readonly NodeSchema[];
}

/**
 * the properties a node's schema refuses, against its closest variant
 * @param schema the node type's attribute schema
 * @param attributes the row's properties
 * @returns the refused property names; empty when the row validates
 */
function refusedOf(schema: NodeSchema, attributes: Readonly<Record<string, unknown>>): string[] {
  const variants = schema.options ?? [schema];
  const verdicts = variants.map((variant) => {
    const verdict = variant.safeParse(attributes);

    return verdict.success ? [] : [...new Set(verdict.error!.issues.map(({ path }) => String(path[0] ?? "")))];
  });

  // an object-level refusal (a property no variant property names) rules the variant out, since `unmet` can only name properties
  const fits = verdicts.filter((refused) => !refused.includes(""));

  return (fits.length ? fits : verdicts).reduce((best, next) => (next.length < best.length ? next : best));
}

/**
 * places one legacy row as a node of its type (option-E G13): live when the type's
 * schema accepts it, else the same type in the unverified form in the history document
 * @param extraction the file's extraction; the row's lines are marked
 * @param row the typed row
 * @param proof why a refused row goes to history, for the residue
 * @returns where the row went
 */
export function placeRow(extraction: Extraction, row: Row, proof: string): "live" | "unverified" {
  const { document, history, coverage } = extraction;
  const nodes = STATE_DOCUMENTS[extraction.kind].nodes as Readonly<Record<string, { attributes: NodeSchema }>>;
  const live = row.attributes(`${document.path}cx`);
  const origin = { ...row.origin, line: row.span.start };
  const refused = refusedOf(nodes[`state:${row.type}`]!.attributes, { ...live, origin });

  coverage.mark(row.span.start, row.span.end);

  if (!refused.length) {
    extraction.entities.push({ type: row.type, ref: row.ref, attributes: { ...live, origin }, span: row.span, row, ...(row.body && { body: row.body }) });

    return "live";
  }

  history.unverified(row.span, row.type, row.ref, row.attributes(history.path), refused as [string, ...string[]], `${proof}: ${refused.join(", ")}`, {
    ...(row.body && { body: row.body }),
    ...(row.origin && { origin: row.origin }),
  });

  return "unverified";
}

/** one kind's header table and extractor */
export interface GenericKind<Kind extends DocumentKind> {
  readonly kind: Kind;
  /** header fields by lowercase key */
  readonly fields?: Readonly<Record<string, FieldRule>>;
  /** attributes the location states: a stream's Work ID, a memory's agent */
  readonly derive?: (document: LegacyDocument) => Record<string, unknown>;
  /** the leading `- Key: value` list is content rows, never a header */
  readonly headerless?: true;
  /** a leading `- Key: value` bullet whose key matches is a content row `extract` types, never a header field */
  readonly rows?: RegExp;
  /** types the entities the kind recognizes and marks their lines */
  readonly extract?: (extraction: Extraction) => void;
  /** parity: the ids the legacy text names, scanned independently of `extract` */
  readonly legacyIds?: (source: string) => string[];
  /** parity: ids and statuses the legacy text holds, scanned independently of `extract`, and their decoded counterparts */
  readonly facts?: {
    readonly legacy: (document: LegacyDocument) => { readonly ids: readonly string[]; readonly statuses: readonly string[] };
    readonly converted: (decoded: DecodedDocument<Kind>) => { readonly ids: readonly string[]; readonly statuses: readonly string[] };
  };
}

/** the leading instant of a value */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/**
 * tells whether a header value only links sibling documents, which the layout recomputes
 * @param entry the header field
 * @returns true when every link is a relative Markdown path and nothing but labels and separators surround them
 */
export function isNavigation(entry: MetadataEntry): boolean {
  if (!entry.links.length || entry.links.some((link) => !/^[^:]*\.md(?:#.*)?$/.test(link.raw))) return false;

  return (
    entry.raw
      .replace(/\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/[A-Za-z][A-Za-z ]*:/g, "")
      .replace(/[\s·,;|]/g, "") === ""
  );
}

/**
 * the plain text of a front-matter value: YAML reads a bare instant as a date
 * @param value the parsed value
 * @returns its text, an instant without milliseconds
 */
function frontMatterText(value: unknown): string {
  if (value instanceof Date) return value.toISOString().replace(/\.000Z$/, "Z");

  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * the closing line of a front matter block
 * @param lines the file's lines
 * @returns the 1-based line of the closing `---`, or 0 when the file opens with none
 */
function frontMatterLines(lines: readonly string[]): number {
  if (lines[0]?.trim() !== "---") return 0;

  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");

  return close < 0 ? 0 : close + 1;
}

/**
 * the leading `- Key: value` bullets the kind reads as its header
 * @param spec the kind's table
 * @param markdown the read file
 * @returns the header entries, without any the kind types as content rows
 */
function headerEntries<Kind extends DocumentKind>(spec: GenericKind<Kind>, markdown: LegacyMarkdown): readonly MetadataEntry[] {
  const { headerless, rows } = spec;

  if (headerless) return [];

  return rows ? markdown.metadata.filter((entry) => !rows.test(entry.key.replace(/\*/g, ""))) : markdown.metadata;
}

/**
 * maps the header onto root attributes
 * @param spec the kind's table
 * @param extraction what the mapping writes; navigation fields go to its history
 */
function mapHeader<Kind extends DocumentKind>(spec: GenericKind<Kind>, extraction: Extraction): void {
  const { markdown, coverage, attributes, original, history } = extraction;
  const set = (key: string, text: string): boolean => {
    const rule = spec.fields?.[key.toLowerCase().replace(/[\s_]+/g, " ").replace(/-/g, " ")];

    if (!rule) return false;

    const value = rule.value ? rule.value(text) : text;

    attributes[rule.name] = value;
    if (String(value) !== text) original[rule.name] = text;

    return true;
  };

  const closing = frontMatterLines(markdown.lines);

  for (const [key, value] of Object.entries(markdown.frontMatter ?? {})) {
    const text = frontMatterText(value).trim();

    if (!set(key, text) && text) original[key] = text;
  }
  if (closing) coverage.mark(1, closing);

  for (const entry of headerEntries(spec, markdown)) {
    const key = entry.key.replace(/\*/g, "").trim();
    const text = (entry.value || entry.raw).trim();

    coverage.mark(entry.line);

    if (set(key, text)) continue;

    // a field with no property keeps its value under its old name (lead change 1); navigation and empty fields have no value to keep
    if (text && !isNavigation(entry)) {
      original[key] = text;
      continue;
    }

    history.raw({ start: entry.line, end: entry.line }, isNavigation(entry) ? "recomputed-field" : "unmapped-field", `header "${key}" has no ${spec.kind} property`, {
      intended: spec.kind,
      fields: { [key]: text || "(empty)" },
    });
  }
}

/**
 * the unmarked lines as verbatim prose runs, each with its first line
 * @param markdown the read file
 * @param coverage line bookkeeping; every run is marked
 * @returns the runs in document order
 */
function proseRuns(markdown: LegacyMarkdown, coverage: Coverage): { block: ProseBlock; line: number }[] {
  const runs: { block: ProseBlock; line: number }[] = [];
  let run: { start: number; end: number } | undefined;
  const flush = (): void => {
    if (run) {
      runs.push({ block: { prose: markdown.lines.slice(run.start - 1, run.end).join("\n").trim() }, line: run.start });
      coverage.mark(run.start, run.end);
    }
    run = undefined;
  };

  markdown.lines.forEach((text, index) => {
    const line = index + 1;

    if (coverage.has(line)) return flush();

    if (text.trim() === "") return;

    run = run ? { start: run.start, end: line } : { start: line, end: line };
  });
  flush();

  return runs;
}

/**
 * the schema verdict on a root's attributes
 * @param kind document kind
 * @param attributes mapped attributes with their origin
 * @returns the unmet properties, empty when the schema accepts them
 */
function unmetOf(kind: DocumentKind, attributes: Record<string, unknown>): string[] {
  const schema = (STATE_DOCUMENTS[kind].nodes as Record<string, { attributes: { safeParse: (value: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[] }[] } } } }>)[`state:${kind}`]!.attributes;
  const issues = (candidate: Record<string, unknown>): string[] | undefined => {
    const verdict = schema.safeParse(candidate);

    return verdict.success ? [] : verdict.error!.issues.map((issue) => (issue.path.length ? String(issue.path[0]) : ""));
  };
  const found = issues(attributes)!;

  // a record root discriminates on `status`, so a header with no status word fails on the status alone;
  // the other unmet properties show once any status word stands in for it
  if (found.includes("status") && attributes.status === undefined) {
    const rest = RECORD_STATUS_WORDS.map((status) => issues({ ...attributes, status })!).find((list) => !list.includes("status"));

    return [...new Set(["status", ...(rest ?? [])])];
  }

  return [...new Set(found.map((name) => name || kind))];
}

/** a status word of each record kind, which stands in for a missing status only to name the other unmet properties */
const RECORD_STATUS_WORDS = ["accepted", "open", "draft", "pending"] as const;

/**
 * builds a kind migration from a header table and an extractor
 * @param spec the kind's table and extractor
 * @returns the kind migration
 */
export function genericMigration<Kind extends DocumentKind>(spec: GenericKind<Kind>): KindMigration<Kind> {
  return {
    kind: spec.kind,
    convert: (document, context) => convertGeneric(spec, document, context),
    legacyFacts: (document): ParityFacts => ({
      ids: [...(spec.legacyIds?.(document.source) ?? []), ...(spec.facts?.legacy(document).ids ?? [])],
      statuses: [...(spec.facts?.legacy(document).statuses ?? [])],
      edges: [],
      evidence: [],
      links: [],
    }),
    convertedFacts: (decoded): ParityFacts => ({
      ids: [
        ...decoded.blocks.flatMap((block) => ("type" in block ? [`${block.type}:${block.ref}`] : [])),
        ...convertedRowIds(decoded),
        ...(spec.facts?.converted(decoded).ids ?? []),
      ],
      statuses: [...(spec.facts?.converted(decoded).statuses ?? [])],
      edges: [],
      evidence: [],
      links: [],
    }),
  };
}

/** the legacy level-one heading a document opens with */
type Title = LegacyMarkdown["sections"][number];

/**
 * converts one legacy document of a generic kind: a root the schema accepts converts, any other goes to history
 * @param spec the kind's table and extractor
 * @param document the legacy document
 * @param context the scope's converter context
 * @returns the conversion
 */
function convertGeneric<Kind extends DocumentKind>(spec: GenericKind<Kind>, document: LegacyDocument, context: ConvertContext): Conversion<Kind> {
  const refused = notMarkdown(document);

  if (refused) return refused;

  const extraction = extractGeneric(spec, document, context);
  const title = extraction.markdown.sections.find((section) => section.level === 1);

  if (title) extraction.coverage.mark(title.line);

  const origin = rootOrigin(document, context.plannedAt, extraction.original);
  const unmet = unmetOf(spec.kind, { ...extraction.attributes, origin });

  return unmet.length
    ? unconvertibleGeneric(spec, extraction, title, unmet)
    : convertedGeneric(spec, extraction, title, origin);
}

/**
 * maps a legacy document's header and runs the kind's extractor over it
 * @param spec the kind's table and extractor
 * @param document the legacy document
 * @param context the scope's converter context
 * @returns the filled extraction
 */
function extractGeneric<Kind extends DocumentKind>(spec: GenericKind<Kind>, document: LegacyDocument, context: ConvertContext): Extraction {
  const markdown = readLegacyMarkdown(document);
  const derived = spec.derive?.(document) ?? {};
  const workId = typeof derived.workId === "string" ? derived.workId : undefined;
  const history = new HistoryBuilder(document, context, workId);
  const extraction: Extraction = {
    kind: spec.kind,
    document,
    context,
    markdown,
    coverage: new Coverage(markdown),
    attributes: { schema: "essential.state/v1", ...derived },
    original: {},
    entities: [],
    approvals: [],
    actors: [],
    residue: [],
    history,
  };

  mapHeader(spec, extraction);
  spec.extract?.(extraction);

  return extraction;
}

/**
 * the approvals and actors an extraction collected, each only when it collected any
 * @param extraction the filled extraction
 * @returns the side outputs
 */
function extractionSides(extraction: Extraction): Pick<SideOutputs, "approvals" | "actors"> {
  return {
    ...(extraction.approvals.length && { approvals: extraction.approvals }),
    ...(extraction.actors.length && { actors: extraction.actors }),
  };
}

/**
 * keeps a document whose header the schema refuses in history: the header unverified, the entities typed, the prose as preambles
 * @param spec the kind's table and extractor
 * @param extraction the filled extraction
 * @param title the document's level-one heading, when it has one
 * @param unmet the root properties the schema refuses
 * @returns the unconvertible conversion with its history
 */
function unconvertibleGeneric<Kind extends DocumentKind>(spec: GenericKind<Kind>, extraction: Extraction, title: Title | undefined, unmet: readonly string[]): Conversion<Kind> {
  const { document, markdown, coverage, history } = extraction;
  const { schema: _schema, ...attributes } = extraction.attributes;
  const header = headerEntries(spec, markdown);
  const first = header[0]?.line ?? title?.line ?? 1;
  const last = Math.max(first, header.at(-1)?.line ?? first, frontMatterLines(markdown.lines));
  const slug = headingSlug(posix.basename(document.path, ".md"));

  if (title) history.title(title.title);
  history.unverified(
    { start: first, end: last },
    spec.kind,
    `${spec.kind}-${slug}`,
    attributes,
    unmet as [string, ...string[]],
    `the ${spec.kind} header refuses ${unmet.join(", ")}; it is kept unverified`,
    { origin: Object.keys(extraction.original).length ? { original: extraction.original } : {} },
  );
  for (const entity of extraction.entities) {
    // a row's links resolve from the history document, and its origin goes beside the line the history places
    const { origin: _origin, ...attributes } = entity.row?.attributes(history.path) ?? entity.attributes;

    history.node(entity.span, entity.type, entity.ref, attributes, `${spec.kind} ${entity.type} kept typed in history because the header refuses ${unmet.join(", ")}`, {
      ...(entity.body && { body: entity.body }),
      ...(entity.row?.origin && { origin: entity.row.origin }),
      ...(entity.facts && { facts: entity.facts }),
    });
  }
  coverage.preambleRest(history, `${spec.kind} prose kept as a preamble because the header refuses ${unmet.join(", ")}`);
  const output = history.build();

  return { status: "unconvertible", residue: [...extraction.residue, ...history.residue], ...(output && { history: output }), ...extractionSides(extraction) };
}

/**
 * converts a document whose header the schema accepts, interleaving its entities and prose in legacy order
 * @param spec the kind's table and extractor
 * @param extraction the filled extraction
 * @param title the document's level-one heading, when it has one
 * @param origin the root's origin
 * @returns the converted conversion
 */
function convertedGeneric<Kind extends DocumentKind>(spec: GenericKind<Kind>, extraction: Extraction, title: Title | undefined, origin: ReturnType<typeof rootOrigin>): Conversion<Kind> {
  const { markdown, coverage, history } = extraction;
  // entities and prose interleave in legacy order
  const ordered = [
    ...extraction.entities.map(({ span, ...entity }) => ({
      line: span.start,
      block: { type: entity.type, ref: entity.ref, attributes: entity.attributes, ...(entity.body && { body: entity.body }) },
    })),
    ...proseRuns(markdown, coverage),
  ].sort((a, b) => a.line - b.line);
  const output = history.build();

  return {
    status: "converted",
    kind: spec.kind,
    input: {
      attributes: { ...extraction.attributes, origin } as never,
      blocks: [...(title ? [{ prose: markdown.lines[title.line - 1]!.trim() }] : []), ...ordered.map(({ block }) => block)] as never,
    },
    residue: [...extraction.residue, ...history.residue],
    ...(output && { history: output }),
    ...extractionSides(extraction),
  } as Conversion<Kind>;
}

/**
 * a timestamp field: an instant as written, else the text the schema judges
 * @param text field text
 * @returns the instant, or the text
 */
export function instant(text: string): string {
  const match = /^`?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)`?/.exec(text.trim());

  return match && INSTANT.test(match[1]!) ? match[1]! : text;
}

/**
 * a row's timestamp under Q2 as the user extended it to row dates: a value that is only a day is
 * stored at that day's first instant (UTC), and the caller keeps the day in `origin.original`
 * under the property's name, so the precision the source never stated stays visible
 * @param text field text
 * @returns the instant, or the text the schema judges, and the day when it was only a day
 */
export function rowInstant(text: string): { readonly value: string; readonly day?: string } {
  const day = /^`?(\d{4}-\d{2}-\d{2})`?$/.exec(text.trim())?.[1];
  const midnight = `${day}T00:00:00Z`;

  // a day the calendar lacks (2026-02-30) stays as written for the schema to refuse
  if (!day || Number.isNaN(Date.parse(midnight)) || !new Date(midnight).toISOString().startsWith(day)) return { value: instant(text) };

  return { value: midnight, day };
}

/**
 * a status field: its leading word, lowercased
 * @param text field text, possibly with a parenthetical
 * @returns the word
 */
export function word(text: string): string {
  return (/^[A-Za-z-]+/.exec(text.replace(/`/g, "").trim())?.[0] ?? text).toLowerCase();
}

/**
 * the history document of a Markdown file no kind owns (lead change 2): its
 * title heads the history document and its prose becomes preamble nodes
 * @param document the legacy file
 * @param context the scope's converter context
 * @returns the placed residue and the history, or nothing for bytes that are no Markdown text
 */
export function notesHistory(document: LegacyDocument, context: ConvertContext): Pick<Conversion, "history"> & { residue: readonly Residue[] } {
  if (notMarkdown(document)) return { residue: [] };

  const markdown = readLegacyMarkdown(document);
  const history = new HistoryBuilder(document, context, /^(?:works|archive)\/([^/]+)\//.exec(document.path)?.[1]);
  const coverage = new Coverage(markdown);
  const title = markdown.sections.find((section) => section.level === 1);

  if (title) {
    history.title(title.title);
    coverage.mark(title.line);
  }
  coverage.preambleRest(history, "free prose of a file no state kind owns, kept as a preamble");
  const output = history.build();

  return { residue: history.residue, ...(output && { history: output }) };
}
