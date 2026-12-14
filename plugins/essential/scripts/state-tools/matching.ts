/**
 * what `state_find` matches inside one document: text and attribute hits,
 * typed node lists, and the one line of prose each hit shows. Selection
 * goes through `select`; this module only reads the nodes it returns.
 */

import { select } from "contextual-markdown@1.1.0";

import { cap, clean, textOf, valueText, headingText, bodyOf, isEntity } from "./prose.ts";

import type { NodeMatch, NodeQuery, SourceRange } from "contextual-markdown@1.1.0";

import type { LoadedDocument } from "./documents.ts";
import type { NodeView } from "./prose.ts";

/** what to match in a document */
export interface MatchSpec {
  /** patterns, any of which may match; none lists nodes or documents instead */
  readonly patterns: readonly RegExp[];
  /** `state:` node selectors an entity must have, absent for any */
  readonly types?: readonly string[];
  /** attribute filter an entity must satisfy */
  readonly where?: NodeQuery["where"];
  /** neighbouring nodes shown either side of a hit */
  readonly context: number;
}

/** one hit inside a document, ready to print after the document's name */
export interface DocumentHit {
  /** ref of the node the hit belongs to, absent for prose under a heading */
  readonly ref?: string;
  /** names the node within its document: `#<ref>`, or `@<node path>` for prose; a document's path before it equals `CitingNode.key` */
  readonly key: string;
  /** the node's ref and status, or the heading the prose sits under */
  readonly head: string;
  /** the matching text, or the node's summary in a list */
  readonly line: string;
  /** neighbours before the hit, nearest last */
  readonly before: readonly string[];
  /** neighbours after the hit, nearest first */
  readonly after: readonly string[];
}

/** characters of an excerpt kept before the match, so a reader sees what the match belongs to */
const LEAD = 40;

/** longest list line, as in the prototype `state_find` (proto_r14.ts caps a typed list entry at 100): a reader scans a list for the node, not its text */
const LIST_CAP = 100;

/** longest hit line, as in the prototype (110): room for a match and the words around it */
export const HIT_CAP = 110;

/** longest neighbour line: half a hit, since a neighbour only orients the reader */
const NEIGHBOUR_CAP = HIT_CAP / 2;

/** attributes named by their value alone: the summary is what a node is */
const UNLABELLED: ReadonlySet<string> = new Set(["summary", "headline"]);

/**
 * finds the hits of a spec in one document
 * @param loaded the document
 * @param spec what to match
 * @returns hits in document order; with no patterns, the typed nodes, or the document itself
 */
export function matchDocument(loaded: LoadedDocument, spec: MatchSpec): readonly DocumentHit[] {
  const root = loaded.document.json() as NodeView;
  const typed = spec.types !== undefined || spec.where !== undefined;
  const entities = select(loaded.document, {
    // the caller validated every type against the state vocabulary, so each is a `state:<type>` name
    node: (spec.types ?? "state:*") as NodeQuery["node"],
    ...(spec.where === undefined ? {} : { where: spec.where }),
  }).filter((match) => isEntity(match.node as NodeView));

  if (spec.patterns.length === 0) {
    return typed ? entities.map((match) => listed(root, match, spec)) : [documentLine(root)];
  }

  const allowed = typed ? new Set(entities.map((match) => (match.node as NodeView).ref)) : undefined;
  const hits = new Map<string, { readonly order: number; readonly hit: DocumentHit }>();

  const add = (key: string, order: number, hit: DocumentHit): void => {
    if (!hits.has(key)) hits.set(key, { order, hit });
  };

  const frontMatter = typed ? undefined : attributeLine(root, spec.patterns);

  if (frontMatter !== undefined) add("@", -1, { key: "@", head: "", line: frontMatter, before: [], after: [] });

  for (const match of entities) {
    const found = attributeLine(match.node as NodeView, spec.patterns);

    if (found !== undefined) add(`#${(match.node as NodeView).ref}`, startOf(match), hitAt(root, match, found, spec));
  }

  for (const match of select(loaded.document, { text: [...spec.patterns] })) {
    const holder = ancestry(root, match.path).findLast((node) => node.ref !== undefined);

    if (allowed !== undefined && !allowed.has(holder?.ref)) continue;

    add(holder?.ref === undefined ? `@${match.path.join("/")}` : `#${holder.ref}`, startOf(match), hitAt(root, match, excerpt(textOf(match.node as NodeView), spec.patterns), spec));
  }

  return [...hits.values()].sort((left, right) => left.order - right.order).map(({ hit }) => hit);
}

/**
 * reads where a match starts in the source
 * @param match a match from a parsed document
 * @returns the offset
 */
function startOf(match: NodeMatch): number {
  // a parsed document records the position of every node
  return ((match.range as SourceRange).start.offset as number);
}

/**
 * walks a path from the root
 * @param root the document's tree
 * @param path a path from `select`, which alternates `children` and indexes
 * @returns the nodes from the root to the node the path leads to
 */
export function ancestry(root: NodeView, path: readonly (string | number)[]): readonly NodeView[] {
  const chain = [root];

  for (let step = 1; step < path.length; step += 2) {
    // a path from `select` leads to a node
    chain.push(((chain.at(-1) as NodeView).children as readonly NodeView[])[path[step] as number] as NodeView);
  }

  return chain;
}

/**
 * builds the hit for a match: its holder, its line, and its neighbours
 * @param root the document's tree
 * @param match the node `select` found
 * @param line the text to show
 * @param spec the spec, for the context size
 * @returns the hit
 */
function hitAt(root: NodeView, match: NodeMatch, line: string, spec: MatchSpec): DocumentHit {
  const chain = ancestry(root, match.path);
  const heldAt = chain.findLastIndex((node) => node.ref !== undefined);
  const holder = chain[heldAt];
  // the holder's depth in the chain; a match with no holder above it is itself the unit
  const depth = heldAt < 0 ? chain.length - 1 : heldAt;
  const neighbours = neighboursOf(chain, depth, match.path, spec.context);

  return {
    ...(holder === undefined ? {} : { ref: holder.ref }),
    key: holder === undefined ? `@${match.path.join("/")}` : `#${holder.ref}`,
    head: holder === undefined ? (sectionHead(root, match.path) ?? "") : head(holder),
    line,
    ...neighbours,
  };
}

/**
 * names the heading above a top-level block, for prose that sits under no node with a ref
 * @param root the document's tree
 * @param path the matched node's path
 * @returns the nearest heading before the block, undefined above the first heading
 */
export function sectionHead(root: NodeView, path: readonly (string | number)[]): string | undefined {
  // the root itself sits under no heading
  if (path.length < 2) return undefined;

  const heading = (root.children ?? [])
    .slice(0, path[1] as number)
    .findLast((node) => node.type === "heading");

  return heading === undefined ? undefined : headingText(heading);
}

/**
 * lists the siblings of a unit within the context window
 * @param chain nodes from the root to the match
 * @param depth the unit's index in the chain
 * @param path the match's path
 * @param context siblings wanted each side
 * @returns the lines before and after, empty for no context
 */
function neighboursOf(
  chain: readonly NodeView[],
  depth: number,
  path: readonly (string | number)[],
  context: number,
): Pick<DocumentHit, "before" | "after"> {
  if (context === 0) return { before: [], after: [] };

  const siblings = (chain[depth - 1]?.children ?? []) as readonly NodeView[];
  const index = path[depth * 2 - 1] as number;
  const line = (node: NodeView): string => cap(`${isEntity(node) ? `${head(node)} ` : ""}${summaryOf(node)}`.trim(), NEIGHBOUR_CAP);

  return {
    before: siblings.slice(Math.max(0, index - context), index).map(line),
    after: siblings.slice(index + 1, index + 1 + context).map(line),
  };
}

/**
 * names an entity: its ref and, when it has one, its status
 * @param node the entity
 * @returns `ref (status)` or `ref`
 */
export function head(node: NodeView): string {
  const status = node.attributes?.status;

  return typeof status === "string" ? `${node.ref} (${status})` : `${node.ref}`;
}

/**
 * says what a node is in one capped line
 * @param node an entity or a block
 * @param limit longest line
 * @returns its summary, headline, or first line of text
 */
export function summaryOf(node: NodeView, limit: number = LIST_CAP): string {
  const text = valueText(node.attributes?.summary) || valueText(node.attributes?.headline) || clean(bodyOf(node).split("\n")[0] ?? "");

  return cap(text, limit);
}

/**
 * builds the list entry of one typed node
 * @param root the document's tree
 * @param match the entity
 * @param spec the spec, for the context size
 * @returns the hit
 */
function listed(root: NodeView, match: NodeMatch, spec: MatchSpec): DocumentHit {
  return hitAt(root, match, summaryOf(match.node as NodeView), spec);
}

/**
 * builds the one-line entry of a document in a list
 * @param root the document's tree
 * @returns its status and headline, or its first heading
 */
export function documentLine(root: NodeView): DocumentHit {
  const status = valueText(root.attributes?.status);
  const title = (root.children ?? []).find((node) => node.type === "heading" && node.depth === 1);

  return {
    key: "@",
    head: status === "" ? "" : `(${status})`,
    line: cap(valueText(root.attributes?.headline) || (title === undefined ? "" : headingText(title)), LIST_CAP),
    before: [],
    after: [],
  };
}

/**
 * finds the first attribute of a node whose text matches
 * @param node the entity
 * @param patterns the patterns
 * @returns `name: excerpt`, or the excerpt alone for a summary, undefined when no attribute matches
 */
function attributeLine(node: NodeView, patterns: readonly RegExp[]): string | undefined {
  for (const [name, value] of Object.entries(node.attributes ?? {})) {
    const text = valueText(value);

    if (patterns.some((pattern) => pattern.test(text))) {
      return `${UNLABELLED.has(name) ? "" : `${name}: `}${excerpt(text, patterns)}`;
    }
  }

  return undefined;
}

/**
 * cuts a window of text around its first match
 * @param raw the text, markup and all
 * @param patterns the patterns
 * @returns the text on one line, cut to a hit's length around the match with an ellipsis for each side cut
 */
export function excerpt(raw: string, patterns: readonly RegExp[]): string {
  const text = clean(raw);
  const at = Math.min(text.length, ...patterns.map((pattern) => pattern.exec(text)?.index ?? Infinity));

  if (text.length <= HIT_CAP) return text;

  // the window leaves room for an ellipsis on each side, so the line never passes the cap
  const window = HIT_CAP - 2;
  const start = Math.max(0, Math.min(at - LEAD, text.length - window));
  const end = start + window;

  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
