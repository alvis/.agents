import { createHash } from "node:crypto";

import { hash, parse, ParseError } from "contextual-markdown@1.1.0";

import type { HashInput, Mdcx } from "contextual-markdown@1.1.0";

/** a stored locator: the uri it cites and the receipt hash a tool recorded for it, if any */
export interface ReceiptLocator {
  /** path or URL as written; `<path>.mdcx#<ref>` cites one node, any other uri the whole file */
  readonly uri: string;
  /** the receipt hash recorded for the uri; absent for a locator that is a URI alone */
  readonly hash?: string;
}

/**
 * the cited file as the caller found it: its bytes, `"unreadable"` when it may exist but could not be
 * read or fetched (a URL, a path outside the root, a permission error), or undefined when it does not exist
 */
export type CitedContent = Uint8Array | "unreadable" | undefined;

/** the receipt hash to record for a uri, or why none can be recorded */
export type ReceiptHashResult =
  | { readonly status: "hashed"; readonly hash: string }
  | { readonly status: "missing" | "ambiguous" | "unparsable" };

/** what checking a stored locator against the cited content found */
export type ReceiptStatus = "unchanged" | "changed" | "present" | "removed" | "unverifiable" | "legacy";

/** a receipt check's result and the one line a reader sees in place of any hash */
export interface ReceiptVerdict {
  /** what the check found */
  readonly status: ReceiptStatus;
  /** the result in words, never naming a digest */
  readonly wording: string;
}

/** the tag the tools record for a cited node */
const NODE_TAG = "mdcx-c1:sha256";

/** the tag the tools record for a whole file */
const FILE_TAG = "file:sha256";

/**
 * every node tag still in use, by the hasher that computes it; the import's pinned version fixes
 * `mdcx-c1`, so a library upgrade that changes the normalizer keeps the old version under its tag
 */
const NODE_HASHERS: ReadonlyMap<string, (node: HashInput) => string> = new Map([[NODE_TAG, hash]]);

/** every whole-file tag still in use, by the hasher that computes it */
const FILE_HASHERS: ReadonlyMap<string, (bytes: Uint8Array) => string> = new Map([
  [FILE_TAG, (bytes: Uint8Array): string => fileHash(sha256(bytes))],
]);

/** a uri citing one node of an MDCX file, capturing the ref after `#` */
const NODE_URI = /^[^#]*\.mdcx#(.+)$/;

/** a tagged hash whose digest a known tag can check: every known tag digests with SHA-256 */
const SHA256_HASH = /^[a-z0-9-]+:sha256:[a-f0-9]{64}$/;

const UTF8 = new TextDecoder("utf-8", { fatal: true });

const UNCHANGED: ReceiptVerdict = { status: "unchanged", wording: "unchanged" };
const CHANGED: ReceiptVerdict = { status: "changed", wording: "changed since recorded" };
const PRESENT: ReceiptVerdict = { status: "present", wording: "present" };
const REMOVED: ReceiptVerdict = { status: "removed", wording: "removed since recorded" };
const LEGACY: ReceiptVerdict = { status: "legacy", wording: "unverified (legacy hash)" };

/**
 * computes the receipt hash a tool records for a locator: the cited node's tagged canonical content for `<path>.mdcx#<ref>`, otherwise the whole file's tagged bytes; `references/state-format.md` owns the encoding
 * @param uri the locator's uri as written
 * @param content the cited file's current bytes
 * @returns the tagged hash, or `missing`, `ambiguous` or `unparsable` when the uri cites a node that cannot be hashed
 */
export function receiptHash(uri: string, content: Uint8Array): ReceiptHashResult {
  return receiptHasher(content)(uri);
}

/**
 * computes receipt hashes for many locators citing one file, parsing it at most once
 * @param content the cited file's current bytes
 * @returns {@link receiptHash} for any uri citing these bytes
 */
export function receiptHasher(content: Uint8Array): (uri: string) => ReceiptHashResult {
  let parsed: { readonly document: Mdcx<string> | undefined } | undefined;

  return (uri) => {
    const ref = NODE_URI.exec(uri)?.[1];

    if (ref === undefined) return { status: "hashed", hash: fileHash(sha256(content)) };

    parsed ??= { document: readDocument(content) };

    return hashedNode(parsed.document?.select({ ref }).map(({ node }) => node));
  };
}

/**
 * hashes the one node a ref names
 * @param nodes the nodes carrying the ref, or undefined when the file does not parse
 * @returns the hash, or why there is none
 */
function hashedNode(nodes: readonly HashInput[] | undefined): ReceiptHashResult {
  if (nodes === undefined) return { status: "unparsable" };

  const [node, ...others] = nodes;

  if (node === undefined) return { status: "missing" };

  return others.length ? { status: "ambiguous" } : { status: "hashed", hash: hash(node) };
}

/**
 * checks a stored locator against the cited file's current content and words the result without printing a hash; presence is checked first, so a removal is reported whatever hash the locator holds
 * @param locator the stored uri and its receipt hash, if any
 * @param content the cited file as the caller found it
 * @returns the verdict and its wording
 */
export function verifyReceipt(locator: ReceiptLocator, content: CitedContent): ReceiptVerdict {
  if (content === undefined) return REMOVED;

  if (content === "unreadable") return unverifiable("unreadable");

  const ref = NODE_URI.exec(locator.uri)?.[1];
  const nodes = ref === undefined ? undefined : citedNodes(ref, content);

  if (ref !== undefined && nodes === undefined) return unverifiable("cited document does not parse");

  if (nodes?.length === 0) return REMOVED;

  if (locator.hash === undefined) return PRESENT;

  return compare(locator.hash, nodes ?? content);
}

/**
 * tags a SHA-256 digest of a whole file's bytes as its receipt hash
 * @param digest lowercase SHA-256 hex of the file's bytes
 * @returns `file:sha256:<digest>`
 */
export function fileHash(digest: string): string {
  return `${FILE_TAG}:${digest}`;
}

/**
 * reads the SHA-256 digest of a recorded whole-file hash, so a binding compares digests whether it was recorded tagged or, in an existing file, untagged
 * @param recorded a `file:sha256:<hex>` hash or a legacy untagged SHA-256 hex, or undefined when the locator holds none
 * @returns the digest, or undefined for no hash or a hash of any other tag
 */
export function fileDigestOf(recorded: string | undefined): string | undefined {
  if (recorded === undefined) return undefined;

  const tag = tagOf(recorded);

  if (tag === undefined) return recorded;

  return tag === FILE_TAG ? recorded.slice(FILE_TAG.length + 1) : undefined;
}

/**
 * compares a recorded hash with the present target, under the hasher its tag names
 * @param recorded the stored receipt hash
 * @param target the nodes carrying the cited ref, or the whole file's bytes
 * @returns the verdict
 */
function compare(recorded: string, target: readonly HashInput[] | Uint8Array): ReceiptVerdict {
  const tag = tagOf(recorded);

  if (tag === undefined) return LEGACY;

  const nodeHasher = NODE_HASHERS.get(tag);
  const fileHasher = FILE_HASHERS.get(tag);

  if (!nodeHasher && !fileHasher) return unverifiable(`unknown hash tag ${tag}`);

  if (!SHA256_HASH.test(recorded)) return unverifiable("malformed hash");

  if (target instanceof Uint8Array)
    return fileHasher ? matchOf(fileHasher(target) === recorded) : unverifiable("hash recorded for a node, not this whole file");

  if (!nodeHasher) return unverifiable("hash recorded for a whole file, not this node");

  if (target.some((node) => nodeHasher(node) === recorded)) return UNCHANGED;

  return target.length > 1 ? unverifiable("ambiguous ref") : CHANGED;
}

/**
 * finds every node carrying a ref in an MDCX file, across namespaces
 * @param ref the cited ref
 * @param content the file's bytes
 * @returns the nodes in document order, or undefined when the bytes are not UTF-8 MDCX that parses
 */
function citedNodes(ref: string, content: Uint8Array): readonly HashInput[] | undefined {
  return readDocument(content)?.select({ ref }).map(({ node }) => node);
}

/**
 * parses UTF-8 bytes as MDCX
 * @param content the file's bytes
 * @returns the document, or undefined when the bytes are not UTF-8 or do not parse
 * @throws {unknown} any failure other than a parse failure, rethrown
 */
function readDocument(content: Uint8Array): Mdcx<string> | undefined {
  const source = decode(content);

  try {
    return source === undefined ? undefined : parse(source);
  } catch (exception) {
    if (exception instanceof ParseError) return undefined;

    throw exception;
  }
}

/**
 * decodes bytes as strict UTF-8
 * @param content the file's bytes
 * @returns the text, or undefined when the bytes are not UTF-8
 */
function decode(content: Uint8Array): string | undefined {
  try {
    return UTF8.decode(content);
  } catch {
    return undefined;
  }
}

/**
 * words an unverifiable result
 * @param reason why the hash cannot be checked
 * @returns the verdict
 */
function unverifiable(reason: string): ReceiptVerdict {
  return { status: "unverifiable", wording: `cannot verify (${reason})` };
}

/**
 * words a completed comparison
 * @param matches whether the recomputed hash equals the recorded one
 * @returns unchanged or changed
 */
function matchOf(matches: boolean): ReceiptVerdict {
  return matches ? UNCHANGED : CHANGED;
}

/**
 * digests bytes with SHA-256
 * @param bytes the content
 * @returns lowercase hex
 */
function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * reads the tag before a receipt hash's digest
 * @param receipt a tagged `<tag>:<hex>` or legacy untagged hash
 * @returns the tag, or undefined for a legacy untagged hash
 */
function tagOf(receipt: string): string | undefined {
  const separator = receipt.lastIndexOf(":");

  return separator < 0 ? undefined : receipt.slice(0, separator);
}
