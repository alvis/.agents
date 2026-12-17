/**
 * the read engine behind `state_read`: selectors over every state document
 * kind through contextual-markdown's `select`, the `brief`, `runnable`, and
 * `outline` views, and narrow-field prose. ADR-4 owns the tool; this module
 * owns what a read returns.
 */

import { select } from "contextual-markdown@1.1.0";

import { locatorTarget, resolveLink, streamOf } from "../state-codec/links.ts";
import { verifyReceipt } from "../state-codec/receipt.ts";

import type { CitedContent, ReceiptStatus, ReceiptVerdict } from "../state-codec/receipt.ts";
import { batchRefusal, isRecord, labelsOf, overCap, MAX_ITEMS, runBatch, unknownField } from "./batch.ts";
import {
  chooseDocument,
  describeParseFailure,
  isParseFailure,
  openSession,
  parsedDocuments,
  resolveScope,
  slugOf,
} from "./documents.ts";
import { FIND_FIELDS, findWith } from "./find.ts";
import { briefView, newTaskSeen, runnableView, snapshotSeen, taskParts, taskView } from "./presets.ts";
import { isTypo, whereOf } from "./query.ts";
import {
  bodyOf,
  cap,
  headingText,
  isEntity,
  renderEntities,
  renderOutline,
  renderRoot,
  renderSequence,
  valueText,
} from "./prose.ts";

import type { NodeMatch, NodeQuery } from "contextual-markdown@1.1.0";

import type { StateIssue } from "../state-codec/document.ts";
import type { DocumentKind } from "../state-model.ts";
import type { DocumentChoice, LoadedDocument, ParseFailure, StateSession } from "./documents.ts";
import type { FieldSpec, NodeView, RenderContext, RenderParams } from "./prose.ts";
import type { BatchEntry } from "./batch.ts";
import type { TaskSeen } from "./presets.ts";
import type { StateFindInput, StateFindOptions } from "./find.ts";
import type { StateWhere } from "./query.ts";

export { isTypo, whereOf };
export type { StateWhere };

/** which neighbours of the node at `ref` to add to the read */
export interface StateAround {
  /** the node's enclosing node */
  readonly parent?: true;
  /** the nodes inside it */
  readonly children?: true;
  /** the nodes it refers to */
  readonly cites?: true;
  /** the nodes of the stream that refer to it */
  readonly citedBy?: true;
  /** the journal events about it */
  readonly journal?: true;
}

/** the `state_read` input: one document, selected by node and rendered as prose */
export interface StateReadInput {
  /** Work ID of the stream; stream documents need it */
  readonly stream?: string;
  /** a document kind, or a stream- or state-root-relative path such as `decisions/zod-only`; default `stream` */
  readonly doc?: string;
  /** picks one file of a kind that has several, such as one decision; `agent` is the same for `memory` */
  readonly slug?: string;
  /** the agent whose `memory` to read */
  readonly agent?: string;
  /** a preset: `brief`, `runnable`, or `outline` */
  readonly view?: string;
  /** one ref, several refs, or a `{ from, to }` run of siblings in document order */
  readonly ref?: string | readonly string[] | { readonly from: string; readonly to: string };
  /** a run of siblings from one ref through another */
  readonly span?: { readonly from: string; readonly to: string };
  /** node type, with or without the `state:` prefix; a list matches any */
  readonly type?: string | readonly string[];
  /** attribute filter */
  readonly where?: StateWhere;
  /** fields to show: a list for one node type, or a list per type */
  readonly fields?: FieldSpec;
  /** a heading and what it owns: a name, a `{ path }`, or a list of either */
  readonly section?: NodeQuery["section"];
  /** table rows by their first cell */
  readonly row?: string | readonly string[];
  /** neighbours of the `ref` node to add */
  readonly around?: StateAround;
  /** only nodes at or after this time, an ISO time or a node ref */
  readonly since?: string;
  /** only nodes at or before this time, an ISO time or a node ref */
  readonly until?: string;
  /** only the last n nodes */
  readonly tail?: number;
  /** most nodes to return */
  readonly limit?: number;
  /** offset a previous read returned, to continue past `limit` */
  readonly cursor?: string;
  /** every field of each node, and no summary cap */
  readonly full?: boolean;
  /** the parts a `view: "task"` read adds to the task, its parent, dependencies and verdict: `plan`, `cites`, `events`, or `all` */
  readonly include?: string | readonly string[];
  /** the reads and searches of one call: each item overrides these fields, and `stream` defaults every item that names none */
  readonly items?: readonly ReadItem[];
}

/** one read of a batch: the fields of a read, which override the call's, and a label for its section */
export type ReadItem =
  | (Omit<StateReadInput, "items"> & { readonly label?: string })
  | { readonly find: StateFindInput; readonly label?: string };

/** collaborators a caller can replace; a search item in a batch needs the same ones a find does */
export type StateReadOptions = StateFindOptions;

/** how a read ended */
export type StateReadStatus =
  | "ok"
  | "empty"
  | "not_found"
  | "parse_error"
  | "legacy_stream"
  | "refused"
  // only a batch gives these: a search item that qmd cannot serve, and an item left for a later call
  | "unsupported"
  | "truncated";

/** what a read returns: prose for the agent, and the reason in machine form */
export interface StateReadResult {
  /** how the read ended */
  readonly status: StateReadStatus;
  /** the reply an agent reads */
  readonly text: string;
  /** the refusal behind a `legacy_stream` status */
  readonly issues?: readonly StateIssue[];
  /** a batch's outcome per item, in input order */
  readonly results?: readonly BatchEntry<StateReadStatus>[];
}

/** views the engine serves */
const VIEWS: readonly string[] = ["brief", "runnable", "outline", "task"];

/** longest list of refs or headings a no-match reply names */
const SUGGESTION_LIMIT = 20;

/** fields that name no attribute but a reader may still ask for */
const PSEUDO_FIELDS: readonly string[] = ["ref", "body", "text", "owner", "acceptance"];

/** attributes that carry the time of a node, in the order tried */
const TIME_ATTRIBUTES: readonly string[] = ["at", "decidedAt", "recordedAt", "requestedAt", "created"];

/** every field of a read, so a batch can tell a stray one; the type keeps the list whole */
const READ_FIELDS: ReadonlySet<string> = new Set(
  Object.keys({
    stream: 0, doc: 0, slug: 0, agent: 0, view: 0, ref: 0, span: 0, type: 0, where: 0, fields: 0, section: 0, row: 0,
    around: 0, since: 0, until: 0, tail: 0, limit: 0, cursor: 0, full: 0, include: 0,
  } satisfies Record<keyof Omit<StateReadInput, "items">, 0>),
);

/**
 * reads state as prose
 * @param root absolute state root
 * @param input what to read and how to select it, or the defaults of the `items` to read
 * @param options replacements for collaborators
 * @returns the reply and how the read ended
 */
export function stateRead(root: string, input: StateReadInput, options: StateReadOptions = {}): StateReadResult {
  return readBatch(openSession(root), input, options);
}

/**
 * reads state through a session the caller supplies, so every item shares what it parsed
 * @param session the state root, possibly overlaid with bytes the caller drafted
 * @param input what to read, or the defaults of the `items` to read
 * @param options replacements for collaborators
 * @returns the reply, with a status per item when the call listed items
 */
export function readBatch(session: StateSession, input: StateReadInput, options: StateReadOptions = {}): StateReadResult {
  if (input.items === undefined) return readOne(session, input, newTaskSeen());

  const refusal = batchRefusal(session, input, "items", READ_FIELDS);

  if (refusal !== undefined) return refusal;

  const items = input.items as readonly unknown[];
  const stray = items.findIndex((item) => !isItem(item));

  if (stray >= 0) return refused(`item ${stray + 1} is neither a read nor a search`);

  // one record of what the reply printed, so a parent or plan section appears once whichever item names it
  const seen = newTaskSeen();
  // an item the batch drops for its budget leaves nothing recorded as printed
  let undo = (): void => undefined;

  return runBatch(
    labelsOf(items as readonly ReadItem[]),
    (index) => {
      undo = snapshotSeen(seen);

      return readItem(session, input, items[index] as ReadItem, options, seen);
    },
    { discard: () => undo() },
  );
}

/**
 * tells whether an item is a read or a search
 * @param item what the caller listed
 * @returns true for an object of read fields, or a `find` object with at most a label beside it
 */
function isItem(item: unknown): boolean {
  if (!isRecord(item)) return false;

  return "find" in item ? isRecord(item.find) && Object.keys(item).every((key) => key === "find" || key === "label") : true;
}

/**
 * runs one item of a batch
 * @param session the state root
 * @param defaults the call's own fields
 * @param item the read or search to run
 * @param options replacements for collaborators
 * @returns the item's reply, a refusal when it carries a field the tool does not take
 */
function readItem(session: StateSession, defaults: StateReadInput, item: ReadItem, options: StateReadOptions, seen: TaskSeen): StateReadResult {
  if ("find" in item) {
    const stray = unknownField(item.find, FIND_FIELDS);

    return stray === undefined ? findWith(session, { stream: defaults.stream, ...item.find }, options) : refused(stray);
  }

  const stray = unknownField(item, READ_FIELDS);

  return stray === undefined ? readOne(session, { ...defaults, ...item }, seen) : refused(stray);
}

/**
 * reads one document
 * @param session the state root
 * @param input what to read and how to select it
 * @returns the reply and how the read ended
 */
function readOne(session: StateSession, input: StateReadInput, seen: TaskSeen): StateReadResult {
  const issue = windowIssue(input);

  if (issue !== undefined) return refused(issue);

  const scope = scopeOf(session, input.stream);

  if (typeof scope === "object") return scope;

  const view = input.view;

  if (view !== undefined && !VIEWS.includes(view)) {
    return refused(`unsupported view '${view}'. Views: ${VIEWS.join(", ")}`);
  }

  if (input.include !== undefined && view !== "task") return refused("include applies to view 'task'");

  const doc = view === "brief" || view === "runnable" || view === "task" ? "stream" : (input.doc ?? "stream");
  const choice = chooseDocument(session, { doc, scope, slug: input.slug ?? input.agent });

  return choice.status === "found" ? readDocument(session, scope, choice.path, input, seen) : answer(session, choice, input);
}

/** the library's refusal of a malformed query, the one error a read turns into a reply */
class QueryRefusal extends Error {}

/**
 * runs a query, turning the library's malformed-query `TypeError` and unresolvable-span `RangeError` into refusals and letting every other error through
 * @param document the parsed document
 * @param query the query
 * @returns the matches
 * @throws {QueryRefusal} when the library rejects the query
 */
function runQuery(document: LoadedDocument["document"], query: NodeQuery): readonly NodeMatch[] {
  try {
    return select(document, query);
  } catch (exception) {
    if (exception instanceof TypeError || exception instanceof RangeError) throw new QueryRefusal(exception.message);

    throw exception;
  }
}

/**
 * checks the paging arguments
 * @param input the read
 * @returns what is wrong with them, undefined when they are fine
 */
function windowIssue(input: StateReadInput): string | undefined {
  for (const name of ["tail", "limit"] as const) {
    const value = input[name];

    if (value !== undefined && !(Number.isInteger(value) && value >= 0)) return `${name} must be a non-negative integer, got ${String(value)}`;
  }

  if (input.cursor !== undefined && !/^\d+$/.test(input.cursor)) return `cursor must be a non-negative integer, got '${input.cursor}'`;

  return undefined;
}

/**
 * resolves the stream argument
 * @param session the state root
 * @param stream the stream the input names
 * @returns the scope, undefined when none was named, or the refusal when it does not exist
 */
function scopeOf(session: StateSession, stream: string | undefined): string | undefined | StateReadResult {
  if (stream === undefined) return undefined;

  const resolved = resolveScope(session, stream);

  if ("invalid" in resolved) return refused(resolved.invalid);

  return "scope" in resolved
    ? resolved.scope
    : { status: "not_found", text: `no stream '${stream}'. Streams: ${resolved.known.join(", ") || "none"}` };
}

/**
 * words a choice that found no single document
 * @param session the state root
 * @param choice what the document search returned
 * @param input the read, whose `full` asks for every file of a listing in full
 * @returns the reply
 */
function answer(
  session: StateSession,
  choice: Exclude<DocumentChoice, { status: "found" }>,
  input: StateReadInput,
): StateReadResult {
  switch (choice.status) {
    case "legacy_stream":
      return {
        status: "legacy_stream",
        text: `legacy Markdown stream: ${choice.issue.message}`,
        issues: [choice.issue],
      };
    case "missing":
      return { status: "not_found", text: choice.message };
    case "listing":
      return {
        status: "ok",
        text: input.full === true ? fullListing(session, choice.kind, choice.paths) : listing(session, choice.kind, choice.paths),
      };
  }
}

/**
 * lists the files of a kind with their status, title, and headline
 * @param session the state root
 * @param kind the document kind
 * @param paths the files
 * @returns a header line and one row per file
 */
function listing(session: StateSession, kind: DocumentKind, paths: readonly string[]): string {
  return [
    `${kind}: slug | status | title | summary`,
    ...paths.map((path) => {
      // a path from a directory walk exists
      const loaded = session.load(path) as LoadedDocument | ParseFailure;

      if (isParseFailure(loaded)) return `${slugOf(kind, path)} | - | - | ${describeParseFailure(loaded)}`;

      const root = loaded.document.json();
      const title = select(loaded.document, { node: "common:heading" }).find(
        (match) => (match.node as NodeView).depth === 1,
      );

      return [
        slugOf(kind, path),
        valueText(root.attributes?.status) || "-",
        title ? headingText(title.node as NodeView) : "-",
        cap(valueText(root.attributes?.headline)) || "-",
      ].join(" | ");
    }),
  ].join("\n");
}

/**
 * renders every file of a kind in full, each under its slug
 * @param session the state root
 * @param kind the document kind
 * @param paths the files
 * @returns one `## slug` heading and rendering per file
 */
function fullListing(session: StateSession, kind: DocumentKind, paths: readonly string[]): string {
  return paths
    .map((path) => {
      // a path from a directory walk exists
      const loaded = session.load(path) as LoadedDocument | ParseFailure;
      const body = isParseFailure(loaded)
        ? describeParseFailure(loaded)
        : renderWhole(loaded, { full: true, context: contextFor(session, new Map(), path) });

      return `## ${slugOf(kind, path)}\n${body}`;
    })
    .join("\n");
}

/**
 * reads one chosen document
 * @param session the state root
 * @param scope the stream directory, when one was named
 * @param path the document
 * @param input the read
 * @returns the reply
 */
function readDocument(
  session: StateSession,
  scope: string | undefined,
  path: string,
  input: StateReadInput,
  seen: TaskSeen,
): StateReadResult {
  // the chosen file exists
  const loaded = session.load(path) as LoadedDocument | ParseFailure;

  if (isParseFailure(loaded)) return { status: "parse_error", text: describeParseFailure(loaded) };

  if (input.view === "outline") {
    return ok(renderOutline(select(loaded.document, { node: "common:heading" }).map((match) => match.node as NodeView)));
  }

  const params = { where: whereOf(input.where), limit: input.limit };
  const context = contextFor(session, new Map(), path);
  const home = scope ?? streamOf(path);

  if (input.view === "brief") return ok(briefView(session, loaded, { ...params, context }));

  if (input.view === "runnable") return ok(runnableView(loaded, { ...params, fields: input.fields, context }));

  if (input.view === "task") return taskRead(session, home, loaded, input, seen);

  return selectDocument(session, home, loaded, input);
}

/**
 * reads the working context of the tasks a `view: "task"` read names
 * @param session the state root
 * @param scope the stream directory
 * @param loaded the stream's `state.mdcx`
 * @param input the read, whose `ref` names one task or a list of tasks
 * @returns the reply; a list answers one section per task
 */
function taskRead(session: StateSession, scope: string | undefined, loaded: LoadedDocument, input: StateReadInput, seen: TaskSeen): StateReadResult {
  const ref = input.ref;

  if (ref === undefined || (Array.isArray(ref) && ref.length === 0)) return refused("view 'task' needs a ref: one task ref or a list of them");

  if (isRange(ref)) return refused("view 'task' takes a task ref or a list of them, not a from/to run");

  if (Array.isArray(ref) && ref.length > MAX_ITEMS) return refused(overCap("ref", ref.length));

  const parts = taskParts(input.include);

  if (typeof parts === "string") return refused(parts);

  const read = (document: LoadedDocument, part: StateReadInput) => selectDocument(session, scope, document, part);
  const refs = typeof ref === "string" ? [ref] : (ref as readonly string[]);

  const options = { parts, fields: input.fields, seen };

  if (typeof ref === "string") return taskView(session, loaded, ref, read, { ...options, list: false }) as StateReadResult;

  // a ref the list drops for its budget leaves nothing recorded as printed
  let undo = (): void => undefined;

  return runBatch(
    refs,
    (index) => {
      undo = snapshotSeen(seen);

      return taskView(session, loaded, refs[index] as string, read, { ...options, list: refs.length > 1 }) as StateReadResult;
    },
    { noun: "ref", discard: () => undo() },
  );
}

/**
 * wraps text as a successful read
 * @param text the reply
 * @returns the result
 */
function ok(text: string): StateReadResult {
  return { status: "ok", text };
}

/**
 * wraps text as a refusal
 * @param text the reply
 * @returns the result
 */
function refused(text: string): StateReadResult {
  return { status: "refused", text };
}

/**
 * reads a document by selector, or whole
 * @param session the state root
 * @param scope the stream directory, when one was named
 * @param loaded the document
 * @param input the read
 * @returns the reply
 */
function selectDocument(
  session: StateSession,
  scope: string | undefined,
  loaded: LoadedDocument,
  input: StateReadInput,
): StateReadResult {
  const query = queryOf(input);
  const origins = new Map<NodeView, string>();
  const context = contextFor(session, origins, loaded.path);
  const full = input.full === true;
  const listRead =
    query === undefined ||
    (input.ref === undefined &&
      input.span === undefined &&
      input.section === undefined &&
      input.row === undefined);
  const capped =
    !full &&
    listRead &&
    [input.type, input.where, input.tail, input.limit, input.since, input.until].some((value) => value !== undefined);
  const params: RenderParams = { fields: input.fields, full, capped, context };

  if (query === undefined) {
    return ok(renderWhole(loaded, params));
  }

  try {
    const found = collect(session, scope, loaded, query, input, origins);
    const timed = inTime(loaded, found.nodes.filter((node) => query.node !== "state:*" || isEntity(node)), input);
    const page = paginate(timed, input);

    if (page.nodes.length === 0) return noMatch(loaded, input, found.missing);

    const body = page.nodes.every(isEntity) ? renderEntities(page.nodes, params) : renderSequence(page.nodes, params);
    const extra = input.around === undefined ? [] : neighbours(session, scope, loaded, page.nodes, input.around, params, origins);

    return ok(
      [
        body,
        ...extra,
        ...(found.missing.length > 0 ? [missingLine(found.missing, loaded, input)] : []),
        ...unknownFields(page.nodes, input.fields),
        ...page.footer,
      ].join("\n"),
    );
  } catch (exception) {
    if (exception instanceof QueryRefusal) return refused(exception.message);

    throw exception;
  }
}

/**
 * renders a whole document: its root line, then its prose and entity blocks in order
 * @param loaded the document
 * @param params the render parameters
 * @returns prose
 */
function renderWhole(loaded: LoadedDocument, params: RenderParams): string {
  const root = loaded.document.json();

  return [
    renderRoot(root.type, { ...root.attributes }, params),
    renderSequence(root.children as readonly NodeView[], params),
  ]
    .filter((part) => part !== "")
    .join("\n");
}

/**
 * builds the `select` query a read names
 * @param input the read
 * @returns the query, undefined when the read selects nothing
 */
function queryOf(input: StateReadInput): NodeQuery | undefined {
  const range = isRange(input.ref) ? input.ref : input.span;
  const refs = typeof input.ref === "string" || Array.isArray(input.ref) ? input.ref : undefined;
  const types = input.type === undefined ? undefined : [input.type].flat().map((type): `${string}:${string}` => (type.includes(":") ? (type as `${string}:${string}`) : `state:${type}`));
  const parts: NodeQuery[] = [
    ...(refs === undefined ? [] : [{ ref: refs }]),
    ...(range === undefined ? [] : [{ span: range }]),
    ...(types === undefined ? [] : [{ node: types }]),
    ...(input.where === undefined ? [] : [{ where: whereOf(input.where) }]),
    ...(input.section === undefined ? [] : [{ section: input.section }]),
    ...(input.row === undefined ? [] : [{ row: input.row }]),
  ];

  const windowed = [input.tail, input.limit, input.since, input.until, input.cursor].some((value) => value !== undefined);

  // a window over a whole document means its entity blocks, which `isEntity` separates from the root
  if (parts.length === 0) return windowed ? { node: "state:*" } : undefined;

  return Object.assign({}, ...parts);
}

/**
 * tells whether a ref argument is a `{ from, to }` run
 * @param ref the argument
 * @returns true for a run
 */
function isRange(ref: StateReadInput["ref"]): ref is { readonly from: string; readonly to: string } {
  return typeof ref === "object" && !Array.isArray(ref);
}

/** what a selection found, and the refs it was asked for and did not find */
interface Collected {
  readonly nodes: readonly NodeView[];
  readonly missing: readonly string[];
}

/**
 * runs the query, looking for refs in the stream's other documents when the read named no document
 * @param session the state root
 * @param scope the stream directory
 * @param loaded the document read
 * @param query the query
 * @param input the read
 * @param origins records which document each node came from
 * @returns the nodes in document order and the refs not found anywhere
 */
function collect(
  session: StateSession,
  scope: string | undefined,
  loaded: LoadedDocument,
  query: NodeQuery,
  input: StateReadInput,
  origins: Map<NodeView, string>,
): Collected {
  const record = (matches: readonly NodeMatch[], path: string): readonly NodeView[] =>
    matches.map((match) => {
      const node = match.node as NodeView;

      origins.set(node, path);

      return node;
    });
  const refs = typeof input.ref === "string" ? [input.ref] : Array.isArray(input.ref) ? (input.ref as readonly string[]) : undefined;
  const here = record(runQuery(loaded.document, query), loaded.path);

  if (refs === undefined || input.doc !== undefined || scope === undefined) {
    return { nodes: here, missing: refs?.filter((ref) => !here.some((node) => node.ref === ref)) ?? [] };
  }

  const others = parsedDocuments(
    session,
    session.documents(scope).filter((path) => path !== loaded.path),
  );
  const missing = refs.filter((ref) => !here.some((node) => node.ref === ref));
  const elsewhere = missing.flatMap((ref) => {
    const holder = others.find((other) => select(other.document, { ref }).length > 0);

    return holder === undefined ? [] : record(select(holder.document, { ref }), holder.path);
  });

  return {
    nodes: [...here, ...elsewhere],
    missing: missing.filter((ref) => !elsewhere.some((node) => node.ref === ref)),
  };
}

/** a date with no time of day */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * reads a time bound as an instant; a date alone means the start of that day, or its end for an upper bound
 * @param text an ISO time or date
 * @param endOfDay whether a date alone reads as the last millisecond of the day
 * @returns milliseconds since the epoch, NaN when the text is no time
 */
function instantOf(text: string, endOfDay: boolean): number {
  return Date.parse(DATE_ONLY.test(text) ? `${text}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z` : text);
}

/**
 * keeps the nodes inside the read's time window
 * @param loaded the document, whose nodes a ref bound resolves against
 * @param nodes the selection
 * @param input the read
 * @returns the nodes with a time inside the window, or all of them when the read gave no window
 * @throws {QueryRefusal} when a bound is neither a time nor a ref
 */
function inTime(loaded: LoadedDocument, nodes: readonly NodeView[], input: StateReadInput): readonly NodeView[] {
  if (input.since === undefined && input.until === undefined) return nodes;

  const bound = (name: "since" | "until", value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;

    const [match] = select(loaded.document, { ref: value });
    const held = match === undefined ? undefined : timeOf(match.node as NodeView);

    if (held === "") throw new QueryRefusal(`ref ${value} has no time`);

    const instant = instantOf(held ?? value, held === undefined && name === "until");

    if (Number.isNaN(instant)) throw new QueryRefusal(`${name} must be an ISO time or a ref, got '${value}'`);

    return instant;
  };
  const since = bound("since", input.since);
  const until = bound("until", input.until);

  return nodes.filter((node) => {
    const time = instantOf(timeOf(node), false);

    return !Number.isNaN(time) && (since === undefined || time >= since) && (until === undefined || time <= until);
  });
}

/**
 * reads when a node happened
 * @param node the node
 * @returns its ISO time, empty when it has none
 */
function timeOf(node: NodeView): string {
  const attribute = TIME_ATTRIBUTES.find((name) => typeof node.attributes?.[name] === "string");

  return attribute === undefined ? "" : String(node.attributes?.[attribute]);
}

/**
 * applies `tail`, `cursor`, and `limit`
 * @param nodes the selection
 * @param input the read
 * @returns the page and the line telling how to continue
 */
function paginate(nodes: readonly NodeView[], input: StateReadInput): { nodes: readonly NodeView[]; footer: readonly string[] } {
  const tailed = input.tail === undefined ? nodes : nodes.slice(Math.max(0, nodes.length - input.tail));
  const offset = Number(input.cursor ?? 0);
  const rest = tailed.slice(offset);
  const page = input.limit === undefined ? rest : rest.slice(0, input.limit);
  const remaining = rest.length - page.length;

  return {
    nodes: page,
    footer: remaining > 0 ? [`… ${remaining} more (cursor ${offset + page.length})`] : [],
  };
}

/**
 * words an empty selection with what would have matched
 * @param loaded the document
 * @param input the read
 * @param missing the refs asked for and not matched
 * @returns the reply
 */
function noMatch(loaded: LoadedDocument, input: StateReadInput, missing: readonly string[]): StateReadResult {
  const refs = select(loaded.document, { node: "state:*" }).flatMap((match) => ((match.node as NodeView).ref ? [(match.node as NodeView).ref as string] : []));
  const headings = select(loaded.document, { node: "common:heading" }).map((match) => headingText(match.node as NodeView));
  const list = (items: readonly string[]): string =>
    items.length === 0
      ? "none"
      : `${items.slice(0, SUGGESTION_LIMIT).join(", ")}${items.length > SUGGESTION_LIMIT ? `, … ${items.length - SUGGESTION_LIMIT} more` : ""}`;
  const filtered = missing.some((ref) => select(loaded.document, { ref }).length > 0);
  const absent = missing.some((ref) => select(loaded.document, { ref }).length === 0);
  const lead =
    missing.length === 0
      ? `no match in ${loaded.path}${input.since === undefined && input.until === undefined ? "" : " in that time window"}`
      : filtered
        ? `no match: ${missingLine(missing, loaded, input)}`
        : missingLine(missing, loaded, input);

  return { status: absent ? "not_found" : "empty", text: `${lead}. Refs: ${list(refs)}. Headings: ${list(headings)}` };
}

/**
 * words refs a read asked for and did not get: those the filters left out, then those that do not exist
 * @param missing the refs asked for and not matched
 * @param loaded the document searched
 * @param input the read, whose filters explain a ref left out
 * @returns one line
 */
function missingLine(missing: readonly string[], loaded: LoadedDocument, input: StateReadInput): string {
  const found = missing.flatMap((ref) => select(loaded.document, { ref }).map((match) => [ref, match.node as NodeView] as const));
  const absent = missing.filter((ref) => !found.some(([held]) => held === ref));
  const types = input.type === undefined ? [] : [input.type].flat().map((type) => type.replace(/^state:/, ""));
  const excluded = found.map(([ref, node]) =>
    types.length > 0 && !types.includes(node.type)
      ? `${ref} is a ${node.type}, not ${types.join(" or ")}`
      : input.where === undefined
        ? `${ref} is outside the selection`
        : `${ref} is excluded by where`,
  );

  return [...excluded, ...(absent.length > 0 ? [`not found: ${absent.map((ref) => suggest(ref, loaded)).join(", ")}`] : [])].join("; ");
}

/**
 * names a missing ref with the nearest real one
 * @param ref the ref asked for
 * @param loaded the document searched
 * @returns the ref, with `(did you mean X?)` when one is a likely typo
 */
function suggest(ref: string, loaded: LoadedDocument): string {
  const near = select(loaded.document, { node: "state:*" })
    .map((match) => (match.node as NodeView).ref)
    .find((candidate): candidate is string => candidate !== undefined && candidate !== ref && isTypo(ref, candidate));

  return near === undefined ? ref : `${ref} (did you mean ${near}?)`;
}

/**
 * notes the requested fields no node carries, so a typo does not read as an empty value
 * @param nodes the nodes rendered
 * @param fields the fields requested
 * @returns one line per unknown field, with what is available
 */
function unknownFields(nodes: readonly NodeView[], fields: FieldSpec | undefined): readonly string[] {
  if (fields === undefined) return [];

  const requested = Array.isArray(fields) ? (fields as readonly string[]) : Object.values(fields as Record<string, readonly string[]>).flat();
  const available = [...new Set(nodes.flatMap((node) => Object.keys({ ...node.attributes })))];

  return requested
    .filter((field) => !PSEUDO_FIELDS.includes(field) && !available.includes(field))
    .map((field) => `unknown field: ${field} (available: ${[...available, ...PSEUDO_FIELDS].join(", ")})`);
}

/** verdicts a read leaves unsaid: the cited content still matches or still exists, or the hash is legacy and is reported apart */
const QUIET_RECEIPTS: ReadonlySet<ReceiptStatus> = new Set(["unchanged", "present", "legacy"]);

/**
 * checks one stored receipt against the content it cites; the only call into the receipt codec, so a codec change lands here
 * @param locator the stored receipt
 * @param content the cited file's bytes, "unreadable" when it cannot be read, absent when it is gone
 * @returns the status and its wording
 */
function receiptVerdict(locator: Locator, content: CitedContent): ReceiptVerdict {
  return verifyReceipt(locator, content);
}

/**
 * builds the receipt and link lookups a render needs
 * @param session the state root
 * @param origins which document each node came from
 * @param fallback the document a node with no recorded origin sits in
 * @returns the lookups
 */
function contextFor(session: StateSession, origins: ReadonlyMap<NodeView, string>, fallback: string): RenderContext {
  const checked = new Map<string, readonly ReceiptVerdict[]>();
  const verdictsOf = (target: string, locator: Locator): readonly ReceiptVerdict[] => {
    const key = `${target}\u0000${locator.uri}\u0000${locator.hash ?? ""}`;
    const known = checked.get(key);

    if (known !== undefined) return known;

    const content = session.bytes(target);
    // a non-state path absent from the state root may live in the repository, so it is not reported
    const verdicts = content === undefined && !target.endsWith(".mdcx") ? [] : [receiptVerdict(locator, content)];

    checked.set(key, verdicts);

    return verdicts;
  };
  const verdicts = (node: NodeView): readonly ReceiptVerdict[] =>
    locatorsOf(node.attributes).flatMap((locator) => {
      // a URL is never fetched
      const target = locatorTarget(origins.get(node) ?? fallback, locator.uri)?.target;

      return target === undefined ? [] : verdictsOf(target, locator);
    });

  return {
    receipts: (node) => wordings(verdicts(node).filter(({ status }) => !QUIET_RECEIPTS.has(status))),
    legacyReceipts: (node) => wordings(verdicts(node).filter(({ status }) => status === "legacy")),
    resolveText: (link, node) => {
      const target = resolveLink(origins.get(node) ?? fallback, link);
      const ref = target?.targetRef;
      const loaded = target === undefined || ref === undefined ? undefined : session.load(target.target);

      if (ref === undefined || loaded === undefined || isParseFailure(loaded)) return undefined;

      const [match] = select(loaded.document, { ref });

      return match === undefined ? undefined : bodyOf(match.node as NodeView);
    },
  };
}

/**
 * words a node's verdicts once each, so two locators on one node that share a verdict print it once
 * @param verdicts the node's verdicts
 * @returns the distinct wordings
 */
function wordings(verdicts: readonly ReceiptVerdict[]): readonly string[] {
  return [...new Set(verdicts.map(({ wording }) => wording))];
}

/** a stored locator: the uri it cites and, when recorded, the hash it held then */
interface Locator {
  readonly uri: string;
  readonly hash?: string;
}

/**
 * finds every locator, an object with a string `uri`, inside a value
 * @param value an attribute value
 * @returns the pairs
 */
function locatorsOf(value: unknown): readonly Locator[] {
  if (Array.isArray(value)) return value.flatMap(locatorsOf);

  if (typeof value !== "object" || value === null) return [];

  const record = value as Readonly<Record<string, unknown>>;

  if (typeof record.uri !== "string") return Object.values(record).flatMap(locatorsOf);

  return [typeof record.hash === "string" ? { uri: record.uri, hash: record.hash } : { uri: record.uri }];
}

/**
 * renders the neighbours an `around` read adds around its `ref` nodes
 * @param session the state root
 * @param scope the stream directory
 * @param loaded the document read
 * @param nodes the nodes the read selected
 * @param around which neighbours
 * @param params the render parameters
 * @param origins records which document each neighbour came from, so its receipts and links resolve there
 * @returns one block per relation that found nodes
 */
function neighbours(
  session: StateSession,
  scope: string | undefined,
  loaded: LoadedDocument,
  nodes: readonly NodeView[],
  around: StateAround,
  params: RenderParams,
  origins: Map<NodeView, string>,
): readonly string[] {
  const stream = scope === undefined ? [loaded] : documentsOf(session, scope);
  const relations: readonly (readonly [string, (ref: string, home: LoadedDocument) => readonly NodeView[]])[] = [
    ["parent", (ref, home) => axisOf(home, ref, "parent", origins)],
    ["children", (ref, home) => axisOf(home, ref, "children", origins)],
    ["cites", (ref, home) => citesOf(stream, home, ref, origins)],
    [
      "citedBy",
      (ref) =>
        stream.flatMap((other) =>
          tracked(
            origins,
            other.path,
            select(other.document, { refersTo: ref }).map((match) => match.node as NodeView),
          ).filter((node) => isEntity(node) && node.ref !== ref),
        ),
    ],
    ["journal", (ref) => journalOf(session, scope, ref, origins)],
  ];

  // a node came from the document read or one of the stream's documents, all of which `[loaded, ...stream]` holds
  const homeOf = (node: NodeView): LoadedDocument =>
    [loaded, ...stream].find((document) => document.path === origins.get(node)) as LoadedDocument;

  return nodes.flatMap((node) =>
    node.ref === undefined
      ? []
      : relations
          .filter(([name]) => around[name as keyof StateAround] === true)
          .map(([name, find]) => [name, find(node.ref as string, homeOf(node))] as const)
          .filter(([, found]) => found.length > 0)
          .map(([name, found]) => `${name} of ${node.ref}:\n${renderEntities(found, params)}`),
  );
}

/**
 * records the document a run of nodes came from
 * @param origins the origin record
 * @param path the document
 * @param nodes nodes of that document
 * @returns the same nodes
 */
function tracked(origins: Map<NodeView, string>, path: string, nodes: readonly NodeView[]): readonly NodeView[] {
  for (const node of nodes) origins.set(node, path);

  return nodes;
}

/**
 * parses every state document of a stream
 * @param session the state root
 * @param scope the stream directory
 * @returns the documents that parse, the stream's own first
 */
function documentsOf(session: StateSession, scope: string): readonly LoadedDocument[] {
  return parsedDocuments(session, session.documents(scope));
}

/**
 * takes the entity nodes above or below a node
 * @param loaded the document
 * @param ref the node's ref
 * @param axis the direction
 * @param origins the origin record
 * @returns entity nodes only; a root and prose are not neighbours worth naming
 */
function axisOf(loaded: LoadedDocument, ref: string, axis: "parent" | "children", origins: Map<NodeView, string>): readonly NodeView[] {
  return tracked(
    origins,
    loaded.path,
    select(loaded.document, { ref, axis }).map((match) => match.node as NodeView),
  ).filter(isEntity);
}

/**
 * finds the nodes a node refers to, in its document or the one a link names
 * @param stream the stream's documents
 * @param loaded the document read
 * @param ref the node's ref
 * @param origins the origin record
 * @returns the cited entity nodes
 */
function citesOf(
  stream: readonly LoadedDocument[],
  loaded: LoadedDocument,
  ref: string,
  origins: Map<NodeView, string>,
): readonly NodeView[] {
  return select(loaded.document, { ref }).flatMap((match) =>
    match.references.flatMap((reference) => {
      const link = reference.document;
      const holder =
        link === undefined
          ? loaded
          : stream.find((other) => other.path === resolveLink(loaded.path, link)?.target);

      return holder === undefined
        ? []
        : tracked(
            origins,
            holder.path,
            select(holder.document, { ref: reference.ref }).map((cited) => cited.node as NodeView),
          );
    }),
  ).filter(isEntity);
}

/**
 * finds the journal events about a node
 * @param session the state root
 * @param scope the stream directory
 * @param ref the node's ref
 * @param origins the origin record
 * @returns the events whose subject is the ref
 */
function journalOf(session: StateSession, scope: string | undefined, ref: string, origins: Map<NodeView, string>): readonly NodeView[] {
  const journal = scope === undefined ? undefined : session.load(`${scope}/state/journal.mdcx`);

  return journal === undefined || isParseFailure(journal)
    ? []
    : tracked(
        origins,
        journal.path,
        select(journal.document, { node: "state:event", where: { subject: ref } }).map((match) => match.node as NodeView),
      );
}
