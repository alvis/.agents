import { entitiesOf } from "./document.ts";
import { resolveLink, streamOf } from "./links.ts";
import { fileDigestOf } from "./receipt.ts";

import type { EntityBlock } from "./document.ts";
import type { StateGraph } from "./graph.ts";

/** one approval node of a stream's `approvals.mdcx` */
export type ApprovalNode = EntityBlock<"approvals", "approval">;

/** a file's approval status, derived from its stream's approval nodes */
export interface ApprovalStatus {
  /** whether the file counts as approved now */
  readonly approved: boolean;
  /** the newest node naming the file at its current checksum, or its migrated source; absent when none does */
  readonly decision?: ApprovalNode;
  /** whether a newer node naming the file ended the decision's legacy approval */
  readonly lapsed: boolean;
}

/** a subject or source as `uri` plus the content hash that binds it */
interface Bound {
  readonly uri: string;
  readonly hash: string;
}

/**
 * names the approvals document of the stream a path belongs to
 * @param path state-root-relative path inside a live or archived stream
 * @returns `works/<id>/approvals.mdcx` or `archive/<id>/approvals.mdcx`, or undefined outside a stream
 */
export function approvalsPath(path: string): string | undefined {
  const stream = streamOf(path);

  return stream && `${stream}/approvals.mdcx`;
}

/**
 * derives whether a document is approved from the approval nodes of its stream; `references/approvals.md` owns the rule
 * @param graph a state graph holding the document and, when the stream has one, its `approvals.mdcx`
 * @param documentPath state-root-relative path of the document
 * @returns the status and the node that decided it
 * @throws {Error} when the graph did not decode the document, since its checksum and origin are unknown
 */
export function approvalOf(graph: StateGraph, documentPath: string): ApprovalStatus {
  const document = graph.documents.get(documentPath);
  const checksum = graph.checksums.get(documentPath);

  if (!document || checksum === undefined)
    throw new Error(`${documentPath} is not a decoded document of this graph`);

  const ledgerPath = approvalsPath(documentPath);
  const ledger = ledgerPath === undefined ? undefined : graph.documents.get(ledgerPath);
  const nodes =
    ledgerPath !== undefined && ledger?.kind === "approvals" ? entitiesOf(ledger, "approval") : [];
  const origin = migratedSource(document.attributes);
  const source = origin && { path: locate(documentPath, origin.uri), digest: fileDigestOf(origin.hash) };
  const subjectOf = (node: ApprovalNode): string | undefined =>
    ledgerPath === undefined ? undefined : locate(ledgerPath, node.attributes.subject.uri);
  const names = (node: ApprovalNode): boolean => subjectOf(node) === documentPath;
  const digestOf = (node: ApprovalNode): string | undefined => fileDigestOf(node.attributes.subject.hash);
  const namesSource = (node: ApprovalNode): boolean =>
    node.attributes.state === "legacy" &&
    source?.path !== undefined &&
    subjectOf(node) === source.path &&
    source.digest !== undefined &&
    digestOf(node) === source.digest;
  const current = (node: ApprovalNode): boolean =>
    namesSource(node) || (names(node) && digestOf(node) === checksum);
  const index = nodes.findLastIndex(current);
  const decision = nodes[index];

  if (!decision) return { approved: false, lapsed: false };

  const lapsed =
    decision.attributes.state === "legacy" && nodes.slice(index + 1).some(names);
  const approved =
    !lapsed &&
    (decision.attributes.state === "approved" || decision.attributes.state === "legacy");

  return { approved, decision, lapsed };
}

/**
 * reads the legacy source a migrated document's root origin names
 * @param attributes the document's validated root attributes
 * @returns the hash-bound source, or undefined for a document never migrated
 */
function migratedSource(attributes: unknown): Bound | undefined {
  const origin = property(attributes, "origin");
  const source = property(origin, "source");
  const uri = property(source, "uri");
  const hash = property(source, "hash");

  return typeof uri === "string" && typeof hash === "string" ? { uri, hash } : undefined;
}

/**
 * resolves a state locator's uri against the directory of the document holding it, the rule links follow
 * @param from state-root-relative path of the holding document
 * @param uri the locator's uri as written
 * @returns the state-root-relative path, or undefined for a URL or a path escaping the state root
 */
function locate(from: string, uri: string): string | undefined {
  return /^[a-z][a-z0-9+.-]*:/i.test(uri) ? undefined : resolveLink(from, uri)?.target;
}

/**
 * reads one property of a validated mapping
 * @param value candidate mapping
 * @param key property name
 * @returns the property, or undefined when the value is no mapping
 */
function property(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}
