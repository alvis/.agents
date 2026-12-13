/**
 * the back-link trace behind `state_find`'s `refersTo` and behind every
 * `state_update` reply that lists the nodes citing a changed or removed node.
 * A citation is an attribute ref, a link target, or an inline annotation ref,
 * in the same document or another, in the same stream or another.
 */

import { lstatSync } from "node:fs";
import { join } from "node:path";

import { select } from "contextual-markdown@1.1.0";

import { kindForPath } from "../state-codec/document.ts";
import { resolveLink } from "../state-codec/links.ts";
import { isParseFailure } from "./documents.ts";
import { ancestry, sectionHead } from "./matching.ts";
import { refAttributesOf } from "./ref-attributes.ts";

import type { NodeMatch } from "contextual-markdown@1.1.0";

import type { StateSession } from "./documents.ts";
import type { NodeView } from "./prose.ts";

/** a node a trace starts from: its document, since the same ref can sit in several documents */
export interface CitedNode {
  /** state-root-relative path of the document holding the node */
  readonly path: string;
  /** the node's ref */
  readonly ref: string;
}

/** a node that cites a traced node, directly or through other citing nodes */
export interface CitingNode {
  /** state-root-relative path of the document holding the citing node */
  readonly path: string;
  /** ref of the citing node, or of the nearest node above it that has one; absent for prose under a heading */
  readonly ref?: string;
  /** node type of the citing node, or of the prose block that holds the citation when no node above has a ref */
  readonly type?: string;
  /** heading the citation sits under, named only when no node has a ref */
  readonly section?: string;
  /** the ref it reaches: a traced node at depth 1, a citing node of the previous hop beyond */
  readonly cites: string;
  /** hops from the traced node; 1 is a direct citation */
  readonly depth: number;
  /** where a holder without a ref sits: its path from the document root, so a caller can read its text */
  readonly at?: readonly (string | number)[];
  /** names the holder across documents: `<path>#<ref>`, or `<path>@<node path>` for prose; equals `DocumentHit.key` of the same node under its document's path */
  readonly key: string;
}

/** what a trace found, and what it could not read */
export interface Citations {
  /** the citing nodes in discovery order */
  readonly nodes: readonly CitingNode[];
  /** state-root-relative paths of documents that write a traced ref but do not parse, so their citations are unknown */
  readonly unreadable: readonly string[];
}

/** where a citation sits: the node that stands for it */
interface Holder {
  readonly ref?: string;
  readonly type: string;
  readonly section?: string;
  /** the node's path from the root, kept for a holder that has no ref */
  readonly at?: readonly (string | number)[];
  /** names the holder across documents; two matches inside one holder share it */
  readonly key: string;
}

/**
 * lists the stream directories of a state root, live then archived
 * @param session the state root
 * @returns `works/<id>` and `archive/<id>` for every stream directory
 */
export function streamScopes(session: StateSession): readonly string[] {
  return ["works", "archive"].flatMap((folder) =>
    session
      .streams()
      .map((id) => `${folder}/${id}`)
      .filter((scope) => lstatSync(join(session.root, scope), { throwIfNoEntry: false })?.isDirectory()),
  );
}

/**
 * lists every state document of a state root: the root's own and each stream's
 * @param session the state root
 * @returns state-root-relative paths; a legacy Markdown document is not one
 */
export function allDocuments(session: StateSession): readonly string[] {
  return [session.documents(""), ...streamScopes(session).map((scope) => session.documents(scope))]
    .flat()
    .filter((path) => kindForPath(path) !== undefined);
}

/**
 * follows citations backwards from nodes, hop by hop, never visiting a node twice
 * @param session the state root
 * @param refs the nodes to trace from
 * @param depth hops to follow; 1 lists only the direct citations
 * @param paths documents to search; every state document of the root when omitted
 * @returns the citing nodes in discovery order, each once per node it cites (a node that is itself traced, or already found closer, is left out), and the documents that could not be read
 */
export function citingNodes(
  session: StateSession,
  refs: readonly CitedNode[],
  depth: number,
  paths: readonly string[] = allDocuments(session),
): Citations {
  const seen = new Set(refs.map(({ path, ref }) => `${path}#${ref}`));
  const found: CitingNode[] = [];
  const unreadable = new Set<string>();
  let frontier = refs;

  for (let hop = 1; hop <= depth && frontier.length > 0; hop += 1) {
    const reached = new Map<string, CitedNode>();
    const pairs = new Set<string>();

    for (const seed of frontier) {
      for (const holder of holdersCiting(session, seed, paths, unreadable)) {
        const pair = `${holder.key}>${seed.path}#${seed.ref}`;

        if (seen.has(holder.key) || pairs.has(pair)) continue;

        pairs.add(pair);
        found.push({
          path: holder.path,
          ...(holder.ref === undefined ? {} : { ref: holder.ref }),
          type: holder.type,
          ...(holder.section === undefined ? {} : { section: holder.section }),
          ...(holder.at === undefined ? {} : { at: holder.at }),
          cites: seed.ref,
          depth: hop,
          key: holder.key,
        });

        if (holder.ref !== undefined) reached.set(holder.key, { path: holder.path, ref: holder.ref });
      }
    }

    for (const key of reached.keys()) seen.add(key);

    frontier = [...reached.values()];
  }

  return { nodes: found, unreadable: [...unreadable] };
}

/**
 * finds the holders in the searched documents that cite one node
 * @param session the state root
 * @param seed the cited node
 * @param paths documents to search
 * @param unreadable collects the documents that write the ref but do not parse
 * @returns one holder per citing node, with its document
 */
function holdersCiting(
  session: StateSession,
  seed: CitedNode,
  paths: readonly string[],
  unreadable: Set<string>,
): readonly (Holder & { readonly path: string })[] {
  return paths
    // a document that never writes the ref cannot cite it, so most documents are not parsed
    .filter((path) => session.content(path)?.includes(seed.ref))
    .flatMap((path) => {
      const loaded = session.load(path);

      if (loaded === undefined || isParseFailure(loaded)) {
        unreadable.add(path);

        return [];
      }

      const root = loaded.document.json() as NodeView;
      // the library counts a bare attribute value only when the same document carries the ref, and lists no
      // reference for it, so a journal's `subject: task-X` needs the attributes named and the value read here:
      // a bare value means a node of the stream's state
      const home = streamState(path);
      const attributes = refAttributesOf(path);
      // the library's own rule is that a bare value names a node of the same document, so the stream's state
      // is the fallback only for a document that holds no node of that ref
      const holdsOwn = select(loaded.document, { ref: seed.ref }).length > 0;
      const named = (match: NodeMatch): boolean =>
        points(match, path, seed, path) || (!holdsOwn && home === seed.path && holdsBare(match.node as NodeView, attributes, seed.ref));
      const matches = [
        ...select(loaded.document, { refersTo: seed.ref }).filter((match) => points(match, path, seed, path)),
        ...select(loaded.document, { refersTo: { ref: seed.ref, attributes } }).filter(named),
      ];

      return [...new Map(matches.map((match) => [match.path.join("/"), match])).values()].map((match) => ({
        ...holderOf(root, path, match.path),
        path,
      }));
    });
}

/**
 * tells whether a node holds a ref as a whole attribute value, alone or in a list
 * @param node the matched node
 * @param attributes the attributes that may hold a ref
 * @param ref the ref
 * @returns true when one of the attributes is exactly the ref or lists it
 */
function holdsBare(node: NodeView, attributes: readonly string[], ref: string): boolean {
  return attributes.some((name) => {
    const value = node.attributes?.[name];

    return value === ref || (Array.isArray(value) && value.includes(ref));
  });
}

/**
 * names the document a bare attribute ref means: the state of the stream the document belongs to
 * @param path state-root-relative path of a document
 * @returns the stream's `state.mdcx`, or the document itself when it belongs to no stream
 */
function streamState(path: string): string {
  const [folder, id] = path.split("/");

  return (folder === "works" || folder === "archive") && id !== undefined ? `${folder}/${id}/state.mdcx` : path;
}

/**
 * tells whether a match's references reach one node, not a node of the same ref in another document
 * @param match the node `select` found
 * @param from document holding the match
 * @param seed the cited node
 * @param bare the document a reference without one names
 * @returns true when a reference names the ref and resolves to the cited document
 */
function points(match: NodeMatch, from: string, seed: CitedNode, bare: string): boolean {
  return match.references.some(
    (reference) =>
      reference.ref === seed.ref &&
      (reference.document === undefined ? bare : resolveLink(from, reference.document)?.target) === seed.path,
  );
}

/**
 * finds the node that stands for a citation: the node itself, or the nearest one above it with a ref
 * @param root the document's tree
 * @param document state-root-relative path of the document
 * @param path the matched node's path from the root
 * @returns the holder
 */
function holderOf(root: NodeView, document: string, path: readonly (string | number)[]): Holder {
  const chain = ancestry(root, path);
  const named = chain.findLast((node) => node.ref !== undefined);

  if (named !== undefined) {
    return { ref: named.ref, type: named.type, key: `${document}#${named.ref}` };
  }

  const section = sectionHead(root, path);

  return {
    type: (chain.at(-1) as NodeView).type,
    ...(section === undefined ? {} : { section }),
    at: path,
    key: `${document}@${path.join("/")}`,
  };
}
