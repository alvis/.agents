/**
 * the find engine behind `state_find`: text, regex, scope, kind, attribute,
 * and phase filters, meaning search through qmd, and the back-link trace.
 * ADR-4 owns the tool; this module owns what a find returns.
 *
 * Nodes are selected with the library's `select`; its `search` is not used for text because it matches
 * only a block's own text (it found nothing for `migrat` in the replay stream's journal, where the 2,013
 * characters of hits sit in `summary` attributes) and writes each whole matched node (1,467 characters for
 * one term in one state document) where a find line is capped at 110.
 */

import { relative, sep } from "node:path";

import { select } from "contextual-markdown@1.1.0";

import { kindForPath, legacyStreamIssue } from "../state-codec/document.ts";
import { legacyPredecessor } from "../state-codec/scope.ts";
import { STATE_DOCUMENTS } from "../state-model.ts";
import { allDocuments, citingNodes, streamScopes } from "./backlinks.ts";
import { batchRefusal, isRecord, labelsOf, runBatch, unknownField } from "./batch.ts";
import {
  describeParseFailure,
  isParseFailure,
  openSession,
  resolveScope,
  slugOf,
} from "./documents.ts";
import { ancestry, documentLine, head, HIT_CAP, matchDocument, sectionHead, summaryOf } from "./matching.ts";
import { cap, clean, textOf } from "./prose.ts";
import { isTypo, whereOf } from "./query.ts";

import type { BatchEntry } from "./batch.ts";
import type { StateIssue } from "../state-codec/document.ts";
import type { DocumentKind } from "../state-model.ts";
import type { NodeMatch, SourceRange } from "contextual-markdown@1.1.0";

import type { LoadedDocument, ParseFailure, StateSession } from "./documents.ts";
import type { DocumentHit, MatchSpec } from "./matching.ts";
import type { QmdHit, QmdRunner } from "./qmd.ts";
import type { NodeView } from "./prose.ts";
import type { StateWhere } from "./query.ts";

/** the `state_find` input: what to find and where */
export interface StateFindInput {
  /** words to find; several match any of them */
  readonly text?: string | readonly string[];
  /** read each term as a regular expression */
  readonly regex?: boolean;
  /** match letter case; default off */
  readonly caseSensitive?: boolean;
  /** also ask qmd for matches by meaning, which needs `text` */
  readonly semantic?: boolean;
  /** `stream` for the stream named by `stream` (default), `*` for every live stream (a trace with `refersTo` also lists the root documents, unless `phase` is given, since root documents have no phase), `root` for the root documents, or a Work ID */
  readonly in?: string;
  /** Work ID of the current stream, which `in: 'stream'` searches */
  readonly stream?: string;
  /** include archived streams in `in: '*'` */
  readonly archived?: boolean;
  /** document kinds to search */
  readonly kinds?: readonly string[];
  /** node type, with or without the `state:` prefix; a list matches any */
  readonly type?: string | readonly string[];
  /** attribute filter */
  readonly where?: StateWhere;
  /** only streams in this phase, or not in it */
  readonly phase?: string | { readonly not: string };
  /** nodes of context shown either side of each hit */
  readonly context?: number;
  /** trace the nodes that cite these refs */
  readonly refersTo?: string | readonly string[];
  /** hops the trace follows; default 1 */
  readonly depth?: number;
  /** reply with the number of hits only */
  readonly count?: boolean;
  /** most hits to list */
  readonly limit?: number;
  /** offset a previous find returned, to continue past `limit` */
  readonly cursor?: string;
  /** the searches of one call: each overrides these fields, and `label` names its section */
  readonly searches?: readonly (Omit<StateFindInput, "searches"> & { readonly label?: string })[];
}

/** how a find ended */
export type StateFindStatus = "ok" | "empty" | "not_found" | "legacy_stream" | "refused" | "unsupported" | "truncated";

/** what a find returns: prose for the agent, and the reason in machine form */
export interface StateFindResult {
  /** how the find ended */
  readonly status: StateFindStatus;
  /** the reply an agent reads */
  readonly text: string;
  /** the refusal behind a `legacy_stream` status */
  readonly issues?: readonly StateIssue[];
  /** a batch's outcome per search, in input order */
  readonly results?: readonly BatchEntry<StateFindStatus>[];
}

/** collaborators a caller can replace */
export interface StateFindOptions {
  /** asks qmd for matches by meaning, such as `defaultQmdRunner()`; semantic search reports itself unavailable when absent */
  readonly qmd?: QmdRunner;
}

/** stands in when the caller wires no qmd, so the engine never starts a process on its own */
const NO_RUNNER: QmdRunner = () => ({ status: "unavailable", reason: "no qmd runner is configured" });

/** hits listed when the caller sets no limit: the prototype's page, about 400 tokens of prose */
const DEFAULT_LIMIT = 12;

/** a stream directory searched, or the root documents when `scope` is empty */
interface Scope {
  readonly scope: string;
}

/** one hit with the document it came from */
interface Found {
  readonly path: string;
  readonly hit: DocumentHit;
  /** what follows the document's name before the hit's own text */
  readonly cites?: string;
}

/** every field of a find, so a batch can tell a stray one; the type keeps the list whole */
export const FIND_FIELDS: ReadonlySet<string> = new Set(
  Object.keys({
    text: 0, regex: 0, caseSensitive: 0, semantic: 0, in: 0, stream: 0, archived: 0, kinds: 0, type: 0, where: 0, phase: 0,
    context: 0, refersTo: 0, depth: 0, count: 0, limit: 0, cursor: 0,
  } satisfies Record<keyof Omit<StateFindInput, "searches">, 0>),
);

/**
 * finds nodes in state
 * @param root absolute state root
 * @param input what to find and where, or the defaults of the `searches` to run
 * @param options replacements for collaborators
 * @returns the reply and how the find ended
 */
export function stateFind(root: string, input: StateFindInput, options: StateFindOptions = {}): StateFindResult {
  return findBatch(openSession(root), input, options);
}

/**
 * finds nodes through a session the caller supplies, so every search shares what it parsed
 * @param session the state root, possibly overlaid with bytes the caller drafted
 * @param input what to find, or the defaults of the `searches` to run
 * @param options replacements for collaborators
 * @returns the reply, with a status per search when the call listed searches
 */
export function findBatch(session: StateSession, input: StateFindInput, options: StateFindOptions = {}): StateFindResult {
  if (input.searches === undefined) return findWith(session, input, options);

  const refusal = batchRefusal(session, input, "searches", FIND_FIELDS);

  if (refusal !== undefined) return refusal;

  const searches = input.searches as readonly unknown[];
  const stray = searches.findIndex((search) => !isRecord(search));

  if (stray >= 0) return { status: "refused", text: `item ${stray + 1} is not a search` };

  return runBatch(labelsOf(searches as readonly { readonly label?: string }[]), (index) => {
    const search = searches[index] as StateFindInput;
    const unknown = unknownField(search, FIND_FIELDS);

    return unknown === undefined ? findWith(session, { ...input, ...search }, options) : { status: "refused", text: unknown };
  });
}

/**
 * finds nodes in one session
 * @param session the state root
 * @param input what to find and where
 * @param options replacements for collaborators
 * @returns the reply and how the find ended
 */
export function findWith(session: StateSession, input: StateFindInput, options: StateFindOptions = {}): StateFindResult {
  const refusal = validate(input);

  if (refusal !== undefined) return refusal;

  const scoped = scopesOf(session, input);

  if ("text" in scoped) return scoped;

  // a trace lists root documents beside the streams of `in: '*'`, since a root document can cite a stream's node
  // root documents have no phase, so a phase filter leaves them out
  const scopes = input.refersTo !== undefined && input.in === "*" && input.phase === undefined ? [...scoped.scopes, { scope: "" }] : scoped.scopes;
  const notes: string[] = [...scoped.notes];
  const inScope = scopes.flatMap(({ scope }) => session.documents(scope)).filter((path) => kindForPath(path) !== undefined);
  const paths = inScope.filter((path) => input.kinds === undefined || input.kinds.includes(kindForPath(path) as DocumentKind));
  const loaded: LoadedDocument[] = [];

  for (const path of paths) {
    // a path from a directory walk exists
    const result = session.load(path) as LoadedDocument | ParseFailure;

    if (isParseFailure(result)) notes.push(describeParseFailure(result));
    else loaded.push(result);
  }

  const patterns = patternsOf(input);

  if (typeof patterns === "string") return { status: "refused", text: patterns };

  const spec: MatchSpec = {
    patterns,
    ...(input.type === undefined ? {} : { types: [input.type].flat().map((type) => (type.includes(":") ? type : `state:${type}`)) }),
    ...(input.where === undefined ? {} : { where: whereOf(input.where) }),
    context: input.context ?? 0,
  };
  const found = loaded.flatMap((document) => matchDocument(document, spec).map((hit) => ({ path: document.path, hit })));
  const multiple = scopes.length > 1;

  const traced = input.refersTo === undefined ? undefined : trace(session, input, inScope, paths, found, notes);

  if (traced !== undefined && "text" in traced) return traced;

  const results = traced?.found ?? found;
  const lines = results.map((result) => render(result, multiple));
  const listed = page(lines, input);

  if (typeof listed === "string") return { status: "refused", text: listed };

  const header =
    traced === undefined
      ? `${results.length} ${input.semantic === true ? "text hits" : "hits"}`
      : `${results.length} hits citing ${[input.refersTo].flat().join(", ")}${(input.depth ?? 1) > 1 ? ` (depth ${input.depth})` : ""}`;
  const summary = traced === undefined || traced.outside === 0 ? header : `${header}, ${traced.outside} more citers outside ${scopeName(input)}`;

  // a count never waits for qmd
  if (input.count === true) return { status: results.length === 0 ? "empty" : "ok", text: summary };

  const semantic = input.semantic === true ? meaning(session, input, paths, results, options) : { lines: [], hits: 0 };
  const searched = results.length === 0 ? [`searched ${loaded.length} documents`] : [];

  return {
    status: results.length === 0 && semantic.hits === 0 ? "empty" : "ok",
    text: [summary, ...searched, ...listed, ...semantic.lines, ...notes].join("\n"),
  };
}

/**
 * names the scope a trace listed, for the count of citers left outside it
 * @param input what was asked
 * @returns `this stream` for one stream, `this scope` for several streams or the root documents
 */
function scopeName(input: StateFindInput): string {
  return input.in === "*" || input.in === "root" ? "this scope" : "this stream";
}

/**
 * refuses an input no find can answer
 * @param input what was asked
 * @returns the refusal, undefined when the input can run
 */
function validate(input: StateFindInput): StateFindResult | undefined {
  const unknown = (input.kinds ?? []).find((kind) => !(kind in STATE_DOCUMENTS));
  const terms = [input.text ?? []].flat();

  if (unknown !== undefined) {
    return refused(`unknown kind '${unknown}'. Kinds: ${Object.keys(STATE_DOCUMENTS).join(", ")}`);
  }

  if (input.depth !== undefined && input.refersTo === undefined) return refused("depth needs refersTo");

  if (input.depth !== undefined && !(Number.isInteger(input.depth) && input.depth >= 1)) {
    return refused("depth must be a whole number of hops, 1 or more");
  }

  if (input.context !== undefined && !(Number.isInteger(input.context) && input.context >= 0)) {
    return refused("context must be a whole number of nodes, 0 or more");
  }

  if (input.limit !== undefined && !(Number.isInteger(input.limit) && input.limit >= 1)) {
    return refused("limit must be a whole number, 1 or more");
  }

  if (input.semantic === true && terms.every((term) => term.trim() === "")) {
    return { status: "unsupported", text: "unsupported: semantic search needs text" };
  }

  if (input.semantic === true && input.refersTo !== undefined) {
    return { status: "unsupported", text: "unsupported: semantic search cannot trace refersTo" };
  }

  return undefined;
}

/**
 * wraps text as a refusal
 * @param text the reply
 * @returns the result
 */
function refused(text: string): StateFindResult {
  return { status: "refused", text };
}

/**
 * builds the patterns the terms mean
 * @param input what was asked
 * @returns the patterns, or the refusal for a regex that does not compile
 */
function patternsOf(input: StateFindInput): readonly RegExp[] | string {
  const flags = input.caseSensitive === true ? "" : "i";

  try {
    return [input.text ?? []]
      .flat()
      .filter((term) => term.trim() !== "")
      .map((term) =>
        new RegExp(
          input.regex === true
            ? term
            : term.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"),
          flags,
        ),
      );
  } catch (exception) {
    return `invalid regex: ${(exception as SyntaxError).message}`;
  }
}

/**
 * resolves where a find looks
 * @param session the state root
 * @param input what was asked
 * @returns the stream directories or root documents to search with notes on what was left out, or the reply when the scope cannot be searched
 */
function scopesOf(
  session: StateSession,
  input: StateFindInput,
): { readonly scopes: readonly Scope[]; readonly notes: readonly string[] } | StateFindResult {
  const where = input.in ?? "stream";

  if (where === "root") {
    return input.phase !== undefined || input.archived !== undefined
      ? refused("phase and archived choose streams, so they do not apply to in: 'root'")
      : { scopes: [{ scope: "" }], notes: [] };
  }

  const named = where === "stream" ? input.stream : where;

  if (named === undefined) return refused("name the stream with stream, or search every stream with in: '*'");

  const resolved = where === "*" ? undefined : resolveScope(session, named);

  if (resolved !== undefined && "invalid" in resolved) return refused(resolved.invalid);

  if (resolved !== undefined && "known" in resolved) {
    return { status: "not_found", text: `no stream '${named}'. Streams: ${resolved.known.join(", ") || "none"}` };
  }

  const every = streamScopes(session).filter((scope) => input.archived === true || scope.startsWith("works/"));
  const candidates = resolved === undefined ? every : [resolved.scope];
  const legacy = candidates.flatMap((scope) => {
    const path = legacyPredecessor(session.root, `${scope}/state.mdcx`);

    return path === undefined ? [] : [legacyStreamIssue(path)];
  });
  const live = candidates.filter((scope) => legacyPredecessor(session.root, `${scope}/state.mdcx`) === undefined);
  const phased = input.phase === undefined ? { scopes: live, notes: [] } : inPhase(session, live, input.phase);
  const notes = [...legacy.map((issue) => `legacy Markdown stream: ${issue.message}`), ...phased.notes];

  if (live.length === 0 && legacy.length > 0) {
    return { status: "legacy_stream", text: notes.join("\n"), issues: legacy };
  }

  return { scopes: phased.scopes.map((scope) => ({ scope })), notes };
}

/**
 * keeps the streams in a phase
 * @param session the state root
 * @param scopes live stream directories
 * @param phase the phase wanted, or `{ not }` for any other
 * @returns the streams in the phase and a note for each whose state does not parse
 */
function inPhase(
  session: StateSession,
  scopes: readonly string[],
  phase: NonNullable<StateFindInput["phase"]>,
): { readonly scopes: readonly string[]; readonly notes: readonly string[] } {
  const notes: string[] = [];
  const kept = scopes.filter((scope) => {
    const state = session.load(`${scope}/state.mdcx`);

    if (state === undefined) return false;

    if (isParseFailure(state)) {
      notes.push(describeParseFailure(state));

      return false;
    }

    const current = state.document.json().attributes?.phase;

    return typeof phase === "string" ? current === phase : current !== phase.not;
  });

  return { scopes: kept, notes };
}

/** what a trace lists, and what it leaves out */
interface Traced {
  /** citing nodes inside the scope and kinds asked for */
  readonly found: readonly Found[];
  /** citers in documents outside the scope, counted and not listed */
  readonly outside: number;
}

/**
 * traces the nodes that cite the refs asked for: the refs are looked up in the scope, but the walk reads every document, since a citer in another stream or a root document is still a citer
 * @param session the state root
 * @param input what was asked
 * @param inScope every state document of the scope
 * @param paths the documents of the scope that passed the kind filter
 * @param found the lexical hits, which narrow the trace when text, type, or where were given
 * @param notes where a note on a document that could not be read is added
 * @returns the citing nodes as hits, or the reply when a ref exists nowhere in the scope
 */
function trace(
  session: StateSession,
  input: StateFindInput,
  inScope: readonly string[],
  paths: readonly string[],
  found: readonly Found[],
  notes: string[],
): Traced | StateFindResult {
  const refs = [input.refersTo ?? []].flat();
  const seeds = refs.flatMap((ref) =>
    inScope.flatMap((path) => {
      const document = session.load(path);

      return document === undefined || isParseFailure(document) || select(document.document, { ref }).length === 0
        ? []
        : [{ path, ref }];
    }),
  );
  const missing = refs.filter((ref) => !seeds.some((seed) => seed.ref === ref));

  if (missing.length > 0) {
    return { status: "not_found", text: `no node ${missing.map((ref) => suggest(ref, session, inScope)).join(", ")} in the searched scope` };
  }

  const narrowed = input.text !== undefined || input.type !== undefined || input.where !== undefined;
  const wanted = new Set(found.map(({ path, hit }) => `${path}${hit.key}`));
  const scope = new Set(inScope);
  const citations = citingNodes(session, seeds, input.depth ?? 1);

  for (const path of citations.unreadable) {
    const failure = session.load(path) as ParseFailure;
    const note = `${describeParseFailure(failure)}; citations in it are not listed`;

    // a document of the scope is already noted as a parse failure
    if (!notes.some((known) => known.startsWith(`${path} does not parse`))) notes.push(note);
  }

  const inside = citations.nodes.filter((node) => scope.has(node.path));

  return {
    // a narrowed trace has no text to match outside the scope, so it counts none
    outside: narrowed ? 0 : citations.nodes.length - inside.length,
    found: inside
      .filter((node) => paths.includes(node.path) && (!narrowed || wanted.has(node.key)))
      .map((node) => {
        // a citing node sits in a document of the scope that parsed
        const document = session.load(node.path) as LoadedDocument;
        const root = document.document.json() as NodeView;
        const holder =
          node.ref === undefined
            ? ancestry(root, node.at ?? []).at(-1)
            : // a citing node's ref names a node of its document
              ((select(document.document, { ref: node.ref })[0] as NodeMatch).node as NodeView);
        const cites = `cites ${node.cites}${node.depth > 1 ? ` (hop ${node.depth})` : ""}`;

        return {
          path: node.path,
          cites,
          hit: {
            ...(node.ref === undefined ? {} : { ref: node.ref }),
            key: node.key,
            // a citer without a ref is named by the heading it sits under, so a reader can find the sentence
            head: node.ref === undefined ? (node.section ?? (node.at?.length === 0 ? "front matter" : "before the first heading")) : head(holder as NodeView),
            line: node.ref === undefined && node.at?.length === 0 ? "" : summaryOf(holder as NodeView, HIT_CAP),
            before: [],
            after: [],
          },
        };
      }),
  };
}

/**
 * names a missing ref with the nearest real one
 * @param ref the ref asked for
 * @param session the state root
 * @param paths the documents searched
 * @returns the ref, with `(did you mean X?)` when one is a likely typo
 */
function suggest(ref: string, session: StateSession, paths: readonly string[]): string {
  const near = paths
    .flatMap((path) => {
      const document = session.load(path);

      return document === undefined || isParseFailure(document)
        ? []
        : select(document.document, { node: "state:*" }).map((match) => (match.node as NodeView).ref);
    })
    .find((candidate): candidate is string => candidate !== undefined && isTypo(ref, candidate));

  return near === undefined ? `'${ref}'` : `'${ref}' (did you mean ${near}?)`;
}

/**
 * names a document the way a reader types its kind, with the slug when its file name is not fixed for the kind
 * @param path state-root-relative path
 * @returns `kind` or `kind/slug`
 */
function documentName(path: string): string {
  const kind = kindForPath(path) as DocumentKind;
  const local = path.replace(/^(?:works|archive)\/[^/]+\//, "");
  const fixed = STATE_DOCUMENTS[kind].paths.some((pattern) => pattern.replace(/^works\/\*\//, "") === local);

  return fixed ? kind : `${kind}/${slugOf(kind, path)}`;
}

/**
 * writes one hit as lines
 * @param result the hit and its document
 * @param multiple true when several streams were searched, so the stream is named
 * @returns context before, the hit, and context after
 */
function render(result: Found, multiple: boolean): string {
  const stream = /^(?:works|archive)\/([^/]+)\//.exec(result.path)?.[1];
  const name = `${multiple && stream !== undefined ? `${stream}:` : ""}${documentName(result.path)}`;
  const { hit } = result;
  const lead = [hit.head, result.cites].filter((part) => part !== undefined && part !== "").join(" ");
  const text = hit.line === "" ? "" : `${result.cites === undefined ? " " : ": "}${hit.line}`;

  return [
    ...hit.before.map((line) => `  ${line}`),
    `${name} · ${`${lead}${text}`.trim()}`.trim(),
    ...hit.after.map((line) => `  ${line}`),
  ].join("\n");
}

/**
 * takes the page of hits a find lists
 * @param lines every hit, rendered
 * @param input what was asked
 * @returns the lines to print, with a line saying how to continue; the refusal in words for a cursor that is no offset or lies past the last hit
 */
function page(lines: readonly string[], input: StateFindInput): readonly string[] | string {
  if (input.cursor !== undefined && !/^\d+$/.test(input.cursor)) return "cursor must be an offset a previous find returned";

  const offset = Number(input.cursor ?? 0);

  if (offset > 0 && offset >= lines.length) return `cursor ${offset} is past the last hit (${lines.length})`;

  const limit = input.limit ?? DEFAULT_LIMIT;
  const listed = lines.slice(offset, offset + limit);
  const remaining = lines.length - offset - listed.length;

  return [...listed, ...(remaining > 0 ? [`… ${remaining} more (cursor ${offset + listed.length})`] : [])];
}

/**
 * adds what qmd finds by meaning to a find
 * @param session the state root
 * @param input what was asked
 * @param paths the documents the find searched
 * @param lexical the hits already listed, which a meaning hit does not repeat
 * @param options the runner to ask
 * @returns the lines to append, in words when qmd cannot answer, and how many meaning hits they list
 */
function meaning(
  session: StateSession,
  input: StateFindInput,
  paths: readonly string[],
  lexical: readonly Found[],
  options: StateFindOptions,
): { readonly lines: readonly string[]; readonly hits: number } {
  const limit = input.limit ?? DEFAULT_LIMIT;
  const runner = options.qmd ?? NO_RUNNER;
  // qmd returns hits from every state document, and the scope and kinds drop some, so it is asked for twice the page
  const outcome = runner({ terms: [input.text ?? []].flat().filter((term) => term.trim() !== ""), limit: limit * 2 });

  if (outcome.status === "unavailable") {
    return { lines: [`semantic search unavailable (${outcome.reason}); showing text matches only`], hits: 0 };
  }

  const taken = new Set(lexical.map(({ path, hit }) => `${path}${hit.key}`));
  const lines: string[] = [];
  let outside = 0;

  for (const qmdHit of outcome.hits) {
    const placed = placeHit(session, qmdHit, paths);

    if (placed === undefined) {
      outside += 1;
    } else if (!taken.has(placed.key) && lines.length < limit) {
      taken.add(placed.key);
      lines.push(render(placed.found, false));
    }
  }

  return {
    hits: lines.length,
    lines: [
      ...(lines.length === 0 ? [] : ["by meaning:", ...lines]),
      ...(outside === 0 ? [] : [`${outside} qmd hits fall outside this search`]),
      ...(lines.length === 0 && outside === 0 ? ["no matches by meaning"] : []),
    ],
  };
}

/**
 * maps a qmd hit back to the node holding its line
 * @param session the state root
 * @param hit the file and line qmd returned
 * @param paths the documents the find searched
 * @returns the hit as a node, or the document line when no node holds the line; undefined when the file is not a searched state document
 */
function placeHit(
  session: StateSession,
  hit: QmdHit,
  paths: readonly string[],
): { readonly key: string; readonly found: Found } | undefined {
  const path = relative(session.root, hit.file).split(sep).join("/");
  const loaded = paths.includes(path) ? session.load(path) : undefined;

  if (loaded === undefined || isParseFailure(loaded)) return undefined;

  const root = loaded.document.json() as NodeView;

  // a hit without a line stands for the document, not for whatever node comes first
  if (hit.line === undefined) return { key: `${path}@`, found: { path, hit: documentOf(root) } };

  const line = hit.line;
  const holders = select(loaded.document, {})
    // a parsed document records the range of every node
    .filter((match) => (match.range as SourceRange).start.line <= line && line <= (match.range as SourceRange).end.line);
  // the last node holding the line is the deepest, since a node's children sit inside its range
  const deepest = holders.at(-1) as NodeMatch;
  const holder = holders.map((match) => match.node as NodeView).findLast((node) => node.ref !== undefined);

  if (holder !== undefined) {
    const mapped: DocumentHit = { ref: holder.ref, key: `#${holder.ref}`, head: head(holder), line: summaryOf(holder, HIT_CAP), before: [], after: [] };

    return { key: `${path}${mapped.key}`, found: { path, hit: mapped } };
  }

  // a line in front matter or between blocks belongs to the document
  if (deepest.path.length < 2) return { key: `${path}@`, found: { path, hit: documentOf(root) } };

  const block = deepest.node as NodeView;
  const mapped: DocumentHit = {
    key: `@${deepest.path.join("/")}`,
    head: sectionHead(root, deepest.path) ?? "before the first heading",
    line: cap(clean(textOf(block)), HIT_CAP),
    before: [],
    after: [],
  };

  return { key: `${path}${mapped.key}`, found: { path, hit: mapped } };
}

/**
 * names a document a meaning hit lands on outside any node
 * @param root the document's tree
 * @returns its status and headline, or `front matter` when it has neither, so the reply never shows a bare document name
 */
function documentOf(root: NodeView): DocumentHit {
  const line = documentLine(root);

  return line.head === "" && line.line === "" ? { ...line, head: "front matter" } : line;
}
