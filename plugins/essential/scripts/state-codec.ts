#!/usr/bin/env -S bun --install=force
/**
 * the typed-MDCX state codec: every state reader and writer decodes, encodes,
 * walks, and checks state documents through this module. `scripts/state-model.ts`
 * owns every schema; this module only binds them to locations, links, and the
 * cross-document invariants the schemas cannot see.
 *
 * As a command, `state-codec.ts check <state-relative path> --state-root <dir>`
 * validates one document read from stdin and prints `{status, issues}`; it
 * exits 1 when the document is refused and 6 when its location holds a legacy_stream.
 */

import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  decodeAnyDocument,
  decodeDocument,
  entitiesOf,
  isLegacyStatePath,
  kindForPath,
  legacyStreamIssue,
} from "./state-codec/document.ts";
import { loadStateGraph } from "./state-codec/graph.ts";
import { checkInvariants, registryPath } from "./state-codec/invariants.ts";
import { legacyPredecessor } from "./state-codec/scope.ts";

import type {
  AnyDecodedDocument,
  StateIssue,
} from "./state-codec/document.ts";

export {
  decodeAnyDocument,
  decodeDocument,
  describeIssue,
  encodeDocument,
  entitiesOf,
  isFilesystemMetadata,
  isLegacyStatePath,
  kindForPath,
  legacyStreamIssue,
  StateValidationFailure,
} from "./state-codec/document.ts";
export { loadStateGraph } from "./state-codec/graph.ts";
export {
  legacyPredecessor,
  legacyStatePaths,
  scopeFiles,
} from "./state-codec/scope.ts";
export type { ScopeFiles } from "./state-codec/scope.ts";
export { checkInvariants } from "./state-codec/invariants.ts";
export { approvalOf, approvalsPath } from "./state-codec/approval.ts";
export type { ApprovalNode, ApprovalStatus } from "./state-codec/approval.ts";
export {
  fileDigestOf,
  fileHash,
  receiptHash,
  verifyReceipt,
} from "./state-codec/receipt.ts";
export type {
  CitedContent,
  ReceiptHashResult,
  ReceiptLocator,
  ReceiptStatus,
  ReceiptVerdict,
} from "./state-codec/receipt.ts";
export {
  documentReferences,
  resolveLink,
  streamOf,
} from "./state-codec/links.ts";

export type {
  AnyDecodedDocument,
  AnyDecodeResult,
  DecodedDocument,
  DecodeResult,
  DocumentInput,
  EntityBlock,
  EntityBlockInput,
  ProseBlock,
  StateIssue,
  StateIssueCode,
} from "./state-codec/document.ts";
export type {
  LoadStateGraphOptions,
  StateGraph,
  StateLink,
} from "./state-codec/graph.ts";
export type { DocumentReference, ResolvedLink } from "./state-codec/links.ts";

/** the verdict `state-codec.ts check` prints */
export interface CheckVerdict {
  /** `valid`, `legacy_stream` for a legacy target, otherwise `invalid` */
  readonly status: "valid" | "invalid" | "legacy_stream";
  /** every reason the content is refused */
  readonly issues: readonly StateIssue[];
}

/** where {@link checkDocument} reads what a single document's invariants depend on */
export interface CheckDocumentOptions {
  /** absolute state root holding the target */
  readonly stateRoot: string;
  /** root registry source a child stream document is checked against, in place of the one on disk */
  readonly registry?: string;
}

/**
 * validates one document destined for a state-root location: its schema and the
 * invariants it can break on its own, without loading the rest of its graph
 * @param path state-root-relative target path
 * @param source content to be written
 * @param options state root and root-registry override
 * @returns the verdict
 */
export function checkDocument(
  path: string,
  source: string,
  options: CheckDocumentOptions,
): CheckVerdict {
  const legacy = isLegacyStatePath(path)
    ? path
    : legacyPredecessor(options.stateRoot, path);

  if (legacy) {
    return {
      status: "legacy_stream",
      issues: [legacyStreamIssue(legacy)],
    };
  }

  const kind = kindForPath(path);

  if (!kind) {
    return {
      status: "invalid",
      issues: [
        {
          code: "graph_violation",
          path,
          message: `${path} is not a state document location`,
        },
      ],
    };
  }

  const decoded = decodeAnyDocument(source, kind, path);

  if (decoded.status === "invalid") {
    return { status: "invalid", issues: decoded.issues };
  }

  const issues = documentIssues(path, source, decoded.document, options);

  return issues.length
    ? { status: "invalid", issues }
    : { status: "valid", issues: [] };
}

/**
 * the invariants one decoded document breaks on its own, plus the actors it drops
 * @param path state-root-relative target path
 * @param source content to be written
 * @param document the decoded document
 * @param options state root and root-registry override
 * @returns the issues located in this document
 */
function documentIssues(
  path: string,
  source: string,
  document: AnyDecodedDocument,
  options: CheckDocumentOptions,
): StateIssue[] {
  const issues = (
    document.kind === "approvals"
      ? linkedIssues(path, source, options.stateRoot)
      : checkInvariants({
          stateRoot: options.stateRoot,
          entries: [path],
          documents: new Map<string, AnyDecodedDocument>([
            [path, document],
            ...rootRegistryOf(document, options),
          ]),
          checksums: new Map(),
          links: [],
          issues: [],
        })
  ).filter((issue) => issue.path === path);

  issues.push(...droppedActors(document, options.stateRoot));

  return issues;
}

/**
 * checks a document whose invariants live in its links — an approvals ledger's approvers, subjects, and typed targets —
 * by walking the graph from it as a one-document staged set; the caller keeps only the issues it raises itself, so a
 * sibling's pending link into a node not yet written never refuses it
 * @param path state-root-relative target path
 * @param source content to be written
 * @param stateRoot absolute state root
 * @returns every issue the walk and the invariants raise
 */
function linkedIssues(path: string, source: string, stateRoot: string): StateIssue[] {
  const graph = loadStateGraph(stateRoot, path, { staged: new Map([[path, source]]) });

  return [...graph.issues, ...checkInvariants(graph)];
}

/**
 * decodes the root registry a child stream document's task references need
 * @param document the document being checked
 * @param options state root and root-registry override
 * @returns the registry keyed by its path, or nothing for any other document or an unreadable registry
 */
function rootRegistryOf(
  document: AnyDecodedDocument,
  options: CheckDocumentOptions,
): (readonly [string, AnyDecodedDocument])[] {
  if (document.kind !== "stream" || document.attributes.role !== "child")
    return [];

  const path = registryPath(document.path);
  const absolute = join(options.stateRoot, path);
  const source =
    options.registry ??
    (lstatSync(absolute, { throwIfNoEntry: false })?.isFile()
      ? readFileSync(absolute, "utf8")
      : undefined);
  const registry =
    source === undefined ? undefined : decodeDocument(source, "stream", path);

  return registry?.status === "decoded" ? [[path, registry.document]] : [];
}

/**
 * refuses an actors document that drops an actor the one on disk holds, since approval nodes in any stream may link it;
 * changing an actor or adding one stays allowed
 * @param document the actors document being checked
 * @param stateRoot absolute state root holding the current document
 * @returns one violation per dropped actor ref
 */
function droppedActors(document: AnyDecodedDocument, stateRoot: string): StateIssue[] {
  if (document.kind !== "actors") return [];

  const absolute = join(stateRoot, document.path);
  const current = lstatSync(absolute, { throwIfNoEntry: false })?.isFile()
    ? decodeDocument(readFileSync(absolute, "utf8"), "actors", document.path)
    : undefined;

  if (current?.status !== "decoded") return [];

  const kept = new Set(entitiesOf(document, "actor").map(({ ref }) => ref));

  return entitiesOf(current.document, "actor").flatMap(({ ref }) =>
    kept.has(ref)
      ? []
      : [
          {
            code: "invariant_violation" as const,
            path: document.path,
            ref,
            message: `drops the actor ${ref}, which approval nodes may link`,
          },
        ],
  );
}

/** exit code of each verdict */
const EXIT_CODES = {
  valid: 0,
  invalid: 1,
  legacy_stream: 6,
} as const satisfies Record<CheckVerdict["status"], number>;

const USAGE =
  "usage: state-codec.ts check <state-relative path> --state-root <dir> [--registry-file <root state.mdcx source>] < content\nexit 0 valid, 1 invalid, 2 usage, 6 legacy_stream\n";

if (import.meta.main) {
  const parsed = (() => {
    try {
      return parseArgs({
        allowPositionals: true,
        options: {
          "state-root": { type: "string" },
          "registry-file": { type: "string" },
        },
      });
    } catch {
      return undefined;
    }
  })();
  const [command, path, ...rest] = parsed?.positionals ?? [];
  const stateRoot = parsed?.values["state-root"];
  const registryFile = parsed?.values["registry-file"];

  if (command !== "check" || !path || rest.length || !stateRoot) {
    process.stderr.write(USAGE);
    process.exit(2);
  }

  const verdict = checkDocument(path, readFileSync(0, "utf8"), {
    stateRoot,
    ...(registryFile && { registry: readFileSync(registryFile, "utf8") }),
  });

  process.stdout.write(`${JSON.stringify(verdict)}\n`);
  process.exit(EXIT_CODES[verdict.status]);
}
