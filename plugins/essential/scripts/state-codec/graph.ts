import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { decodeAnyDocument, isLegacyStatePath, kindForPath } from "./document.ts";
import { documentReferences, resolveLink, streamOf } from "./links.ts";
import { legacyPredecessor } from "./scope.ts";

import type { AnyDecodedDocument, StateIssue } from "./document.ts";
import type { DocumentReference } from "./links.ts";

/** one resolved cross-document link */
export interface StateLink {
  /** state-root-relative path of the linking document */
  readonly from: string;
  /** entity block carrying the link; absent for a front-matter link */
  readonly ref?: string;
  /** state-root-relative target document */
  readonly target: string;
  /** entity ref inside the target, when the link names one */
  readonly targetRef?: string;
  /** entity type the target ref must have, when the link's scalar names one */
  readonly node?: string;
}

/** every document reachable from the entries, the links between them, and every refusal */
export interface StateGraph {
  /** absolute state root the paths are relative to */
  readonly stateRoot: string;
  /** state-root-relative entry documents */
  readonly entries: readonly string[];
  /** decoded documents keyed by state-root-relative path, in walk order */
  readonly documents: ReadonlyMap<string, AnyDecodedDocument>;
  /** sha256 hex of each decoded document's bytes as read, staged content included, which an approval's subject hash binds */
  readonly checksums: ReadonlyMap<string, string>;
  /** links that stay inside the state root and inside their work stream */
  readonly links: readonly StateLink[];
  /** every parse, schema, graph, and migration issue found on the walk */
  readonly issues: readonly StateIssue[];
}

/** what the walk reads in place of the disk */
export interface LoadStateGraphOptions {
  /** staged content by state-root-relative path, overlaying the files on disk */
  readonly staged?: ReadonlyMap<string, string>;
}

/**
 * walks the state graph from its entries, reading and decoding each document once
 * @param stateRoot absolute state root
 * @param entry state-root-relative entry document or documents
 * @param options staged overlay
 * @returns the decoded graph and every issue found
 */
export function loadStateGraph(
  stateRoot: string,
  entry: string | readonly string[],
  options: LoadStateGraphOptions = {},
): StateGraph {
  const entries = [
    ...new Set([entry].flat().map((path) => posix.normalize(path))),
  ];
  const issues: StateIssue[] = [];
  const queue = entries.filter((path) => {
    if (resolveLink("", path)?.target === path) return true;

    issues.push({
      code: "graph_violation",
      path,
      message: "entry leaves the state root",
    });

    return false;
  });
  const walk: GraphWalk = {
    stateRoot,
    staged: options.staged,
    documents: new Map(),
    checksums: new Map(),
    links: [],
    issues,
    refused: new Map(),
    queue,
    queued: new Set(queue),
    ledgers: new Set(),
  };

  for (const path of queue) visitDocument(walk, path);

  const { documents, checksums, links } = walk;

  return {
    stateRoot,
    entries,
    documents,
    checksums,
    links,
    issues: [...issues, ...walkRefusals(walk, entries), ...danglingRefs(links, relocatingLocator(walk))],
  };
}

/** where a link's ref was found: the document holding it, the node, and the move records followed to reach it */
interface LocatedRef {
  readonly node: { readonly type: string } | undefined;
  readonly moves: readonly string[];
}

/** the most moves one ref may be followed through, so a cycle of move records cannot loop */
const MAX_MOVES = 8;

/**
 * builds the ref lookup the dangling check uses: the target document first, then any journal `moves`
 * record of the target's stream that sent the ref elsewhere, so a journal link written before a sweep
 * moved its evidence still resolves without the journal being rewritten
 * @param walk the finished walk
 * @returns a lookup of the node a link names, undefined when its target document never decoded
 */
function relocatingLocator(
  walk: GraphWalk,
): (target: string, ref: string) => LocatedRef | undefined {
  const side = new Map<string, AnyDecodedDocument | null>();
  const decoded = (path: string): AnyDecodedDocument | undefined => {
    const walked = walk.documents.get(path);

    if (walked) return walked;
    if (!side.has(path)) side.set(path, sideRead(walk, path));

    return side.get(path) ?? undefined;
  };
  const moves = new Map<string, ReadonlyMap<string, ResolvedMove>>();
  const movesOf = (stream: string): ReadonlyMap<string, ResolvedMove> => {
    const known = moves.get(stream);

    if (known) return known;

    const found = streamMoves(stream, decoded);

    moves.set(stream, found);

    return found;
  };

  return (target, ref) => {
    if (!walk.documents.has(target)) return undefined;

    const followed: string[] = [];
    let at = target;

    while (followed.length <= MAX_MOVES) {
      const node = nodeOf(decoded(at), ref);

      if (node) return { node, moves: followed };

      const stream = streamOf(at);
      const move = stream && movesOf(stream).get(`${at}#${ref}`);

      if (!move || followed.includes(move.event)) return { node: undefined, moves: followed };

      followed.push(move.event);
      at = move.target;
    }

    return { node: undefined, moves: followed };
  };
}

/** one journal move record, resolved against the journal holding it */
interface ResolvedMove {
  /** state-root-relative document the evidence now lives in */
  readonly target: string;
  /** ref of the journal event that recorded the move */
  readonly event: string;
}

/**
 * collects every move record a stream's journal and its segments hold, keyed by the old `<document>#<ref>`
 * @param stream `works/<id>` or `archive/<id>`
 * @param decoded document lookup
 * @returns the new home of each moved ref; a later record wins
 */
function streamMoves(
  stream: string,
  decoded: (path: string) => AnyDecodedDocument | undefined,
): ReadonlyMap<string, ResolvedMove> {
  const found = new Map<string, ResolvedMove>();
  const main = `${stream}/state/journal.mdcx`;
  const journal = decoded(main);
  const segments =
    journal?.kind === "journal"
      ? (journal.attributes.segments ?? []).flatMap((link) => {
          const resolved = resolveLink(main, link);

          return resolved ? [resolved.target] : [];
        })
      : [];

  for (const path of [...segments, main]) {
    const document = decoded(path);

    if (document?.kind !== "journal") continue;

    for (const block of document.blocks) {
      if (!("type" in block) || block.type !== "event") continue;

      for (const move of block.attributes.moves ?? []) {
        const from = resolveLink(path, move.from);
        const to = resolveLink(path, move.to);

        if (!from || !to || streamOf(to.target) !== stream) continue;

        for (const ref of move.refs) found.set(`${from.target}#${ref}`, { target: to.target, event: block.ref });
      }
    }
  }

  return found;
}

/**
 * reads and decodes a document the walk did not reach, for ref lookup only; its own issues are left to a walk that enters it
 * @param walk the walk's state root and overlay
 * @param path state-root-relative path
 * @returns the decoded document, or null when it is absent or does not decode
 */
function sideRead(walk: GraphWalk, path: string): AnyDecodedDocument | null {
  const read = readDocument(walk.stateRoot, path, walk.staged);

  if (!("source" in read)) return null;

  const decoded = decodeAnyDocument(read.source, read.kind, path);

  return decoded.status === "decoded" ? decoded.document : null;
}

/**
 * finds the typed entity block carrying a ref
 * @param document decoded document
 * @param ref entity ref
 * @returns the block, or undefined
 */
function nodeOf(
  document: AnyDecodedDocument | undefined,
  ref: string,
): { readonly type: string } | undefined {
  const node = document?.blocks.find((block) => "ref" in block && block.ref === ref);

  return node && "type" in node ? node : undefined;
}

/** the graph walk's accumulators, which each visit extends */
interface GraphWalk {
  readonly stateRoot: string;
  readonly staged: ReadonlyMap<string, string> | undefined;
  readonly documents: Map<string, AnyDecodedDocument>;
  readonly checksums: Map<string, string>;
  readonly links: StateLink[];
  readonly issues: StateIssue[];
  /** a refused location is reported on every entry and link naming it, not only the first */
  readonly refused: Map<string, string>;
  /** paths to visit, which a visit extends while the walk iterates it */
  readonly queue: string[];
  readonly queued: Set<string>;
  /** a stream's approvals ledger loads with any of its documents, so `approvalOf` never reads an unloaded ledger as "no approval" */
  readonly ledgers: Set<string>;
}

/**
 * reads and decodes one queued document, then queues its stream's ledger and its link targets
 * @param walk the walk's accumulators
 * @param path state-root-relative document path
 */
function visitDocument(walk: GraphWalk, path: string): void {
  const read = readDocument(walk.stateRoot, path, walk.staged);

  if ("refusal" in read) {
    walk.refused.set(path, read.refusal);

    return;
  }

  if ("issue" in read) {
    walk.issues.push(read.issue);

    return;
  }

  const decoded = decodeAnyDocument(read.source, read.kind, path);

  if (decoded.status === "invalid") {
    walk.issues.push(...decoded.issues);

    return;
  }

  walk.documents.set(path, decoded.document);
  walk.checksums.set(path, read.checksum);
  queueLedger(walk, path);
  queueReferences(walk, path, decoded.document);
}

/**
 * queues the approvals ledger of the stream a document belongs to, when it exists
 * @param walk the walk's accumulators
 * @param path state-root-relative document path
 */
function queueLedger(walk: GraphWalk, path: string): void {
  const stream = streamOf(path);
  const ledger = stream && `${stream}/approvals.mdcx`;

  if (ledger && !walk.queued.has(ledger) && present(walk.stateRoot, ledger, walk.staged)) {
    walk.ledgers.add(ledger);
    walk.queued.add(ledger);
    walk.queue.push(ledger);
  }
}

/**
 * records a document's links and queues each target not yet queued
 * @param walk the walk's accumulators
 * @param path state-root-relative document path
 * @param document the decoded document
 */
function queueReferences(walk: GraphWalk, path: string, document: AnyDecodedDocument): void {
  for (const reference of documentReferences(document)) {
    const link = followLink(path, reference);

    if ("message" in link) {
      walk.issues.push(link);
      continue;
    }

    walk.links.push(link);

    if (!walk.queued.has(link.target)) {
      walk.queued.add(link.target);
      walk.queue.push(link.target);
    }
  }
}

/**
 * locates each refusal on every entry, ledger, and link that named the refused path
 * @param walk the finished walk
 * @param entries the walk's entries
 * @returns the graph violations, entries and ledgers first
 */
function walkRefusals(walk: GraphWalk, entries: readonly string[]): StateIssue[] {
  const { refused, ledgers, links } = walk;

  return [
    ...[...entries, ...ledgers].flatMap((path) => refusalAt(refused, path, { path })),
    ...links.flatMap((link) =>
      refusalAt(refused, link.target, {
        path: link.from,
        ...(link.ref && { ref: link.ref }),
      }),
    ),
  ];
}

/**
 * locates a refused target's graph violation on the entry or link that named it
 * @param refused refusal message by refused path
 * @param target path the entry or link names
 * @param located where the naming entry or link sits
 * @param located.path state-root-relative path of the entry or linking document
 * @param located.ref entity block carrying the link
 * @returns the violation, or nothing when the target was not refused
 */
function refusalAt(
  refused: ReadonlyMap<string, string>,
  target: string,
  located: { readonly path: string; readonly ref?: string },
): StateIssue[] {
  const message = refused.get(target);

  return message === undefined
    ? []
    : [{ code: "graph_violation", ...located, message }];
}

/**
 * resolves one link and applies the containment rules
 * @param from linking document
 * @param reference the link and the entity carrying it
 * @returns the resolved link, or the graph violation refusing it
 */
function followLink(
  from: string,
  reference: DocumentReference,
): StateLink | StateIssue {
  const resolved = resolveLink(from, reference.link);
  const located = { path: from, ...(reference.ref && { ref: reference.ref }) };

  if (!resolved) {
    return {
      code: "graph_violation",
      ...located,
      message: `${reference.link} leaves the state root`,
    };
  }

  const source = streamOf(from);
  const target = streamOf(resolved.target);

  if (source && target && source !== target) {
    return {
      code: "graph_violation",
      ...located,
      message: `${reference.link} crosses from ${source} into ${target}`,
    };
  }

  return {
    from,
    ...(reference.ref && { ref: reference.ref }),
    ...resolved,
    ...(reference.node && { node: reference.node }),
  };
}

/**
 * tells whether a path is staged or has any directory entry on disk, a symbolic link included so the walk refuses it
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @param staged overlay content
 * @returns true when the walk should read the path
 */
function present(
  stateRoot: string,
  path: string,
  staged: ReadonlyMap<string, string> | undefined,
): boolean {
  return staged?.has(path) === true || lstatSync(join(stateRoot, path), { throwIfNoEntry: false }) !== undefined;
}

/**
 * reads one document after checking its location
 * @param stateRoot absolute state root
 * @param path state-root-relative path to read
 * @param staged overlay content
 * @returns the source, its checksum, and bound kind, the migration issue a legacy document raises, or why the location is refused
 */
function readDocument(
  stateRoot: string,
  path: string,
  staged: ReadonlyMap<string, string> | undefined,
):
  | {
      readonly source: string;
      readonly checksum: string;
      readonly kind: NonNullable<ReturnType<typeof kindForPath>>;
    }
  | { readonly issue: StateIssue }
  | { readonly refusal: string } {
  if (isLegacyStatePath(path)) return migration(path);

  const kind = kindForPath(path);

  if (!kind) return { refusal: `${path} is not a state document location` };

  const symlink = symlinkedComponent(stateRoot, path);

  if (symlink) return { refusal: `${symlink} is a symbolic link` };

  const legacy = legacyPredecessor(stateRoot, path);

  if (legacy) return migration(legacy);

  const content = staged?.get(path);

  if (content !== undefined)
    return { source: content, checksum: sha256(Buffer.from(content, "utf8")), kind };

  const status = lstatSync(join(stateRoot, path), { throwIfNoEntry: false });

  if (!status) return { refusal: `${path} does not exist` };

  if (!status.isFile()) return { refusal: `${path} is not a regular file` };

  const bytes = readFileSync(join(stateRoot, path));

  return { source: bytes.toString("utf8"), checksum: sha256(bytes), kind };
}

/**
 * hashes bytes as an approval subject's `hash` records them
 * @param bytes file content
 * @returns lowercase sha256 hex
 */
function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * refuses a legacy Markdown state document
 * @param legacy state-root-relative `.md` path
 * @returns the migration issue naming it
 */
function migration(legacy: string): { readonly issue: StateIssue } {
  return {
    issue: {
      code: "migration_required",
      path: legacy,
      message: `${legacy} is a legacy Markdown state document; migrate it to ${legacy}cx`,
    },
  };
}

/**
 * finds the first path component under the state root that is a symbolic link
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @returns the offending relative component, or undefined
 */
function symlinkedComponent(
  stateRoot: string,
  path: string,
): string | undefined {
  const segments = path.split("/");

  return segments
    .map((_, index) => segments.slice(0, index + 1).join("/"))
    .find((component) =>
      lstatSync(join(stateRoot, component), {
        throwIfNoEntry: false,
      })?.isSymbolicLink(),
    );
}

/**
 * reports links naming a ref their decoded target does not contain, even through the journal's move records,
 * or a node of another type than the link's scalar names
 * @param links resolved links
 * @param locate the node a link names, following move records
 * @returns one graph violation per dangling or mistyped ref
 */
function danglingRefs(
  links: readonly StateLink[],
  locate: (target: string, ref: string) => LocatedRef | undefined,
): StateIssue[] {
  return links.flatMap((link) => {
    const found = link.targetRef ? locate(link.target, link.targetRef) : undefined;

    if (!link.targetRef || !found) return [];

    const located = {
      code: "graph_violation" as const,
      path: link.from,
      ...(link.ref && { ref: link.ref }),
    };
    const via = found.moves.length ? ` (moved by ${found.moves.join(", ")})` : "";

    if (!found.node)
      return [{ ...located, message: `${link.target}#${link.targetRef} does not exist${via}` }];

    return link.node && found.node.type !== link.node
      ? [
          {
            ...located,
            message: `${link.target}#${link.targetRef} is a ${found.node.type}, not the ${link.node} its link names${via}`,
          },
        ]
      : [];
  });
}
