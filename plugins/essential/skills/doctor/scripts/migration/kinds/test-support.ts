/**
 * what every kind-migration spec uses: a `ConvertContext` builder, legacy
 * document constructors (inline text or the synthetic fixture root), and
 * {@link runMigration}, which takes one legacy document through the same
 * convert → encode → decode → parity path the planner takes.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  decodeDocument,
  encodeDocument,
  StateValidationFailure,
} from "../../../../../scripts/state-codec.ts";
import { toLegacyDocument } from "../legacy-markdown.ts";
import { compareFacts, placedFacts, placedResidue, rootEvidenceOf, unexplainedFacts } from "../parity.ts";
import { retainedPath } from "../plan.ts";
import { classify } from "./index.ts";
import { streamMigration } from "./stream.ts";

import type {
  DecodedDocument,
  DocumentInput,
} from "../../../../../scripts/state-codec.ts";
import type { DocumentKind } from "../../../../../scripts/state-model.ts";
import type {
  ConvertContext,
  EvidenceOutput,
  KindMigration,
  LegacyDocument,
  MigrationScope,
  ParityFacts,
  Residue,
} from "../contract.ts";
import type { MissingFacts } from "../parity.ts";

/** absolute path of the committed synthetic legacy state root */
export const FIXTURE_ROOT = fileURLToPath(
  new URL("../fixtures/synthetic-root/", import.meta.url),
);

/** the fixed plan clock specs convert under */
export const PLANNED_AT = "2026-01-15T12:00:00Z";

/** the state contract revision specs migrate under, an eight-hex stamp like the bootstrap writes */
export const CONTRACT_REVISION = "c0de5eed";

/** what a spec may override in a {@link context} */
export interface ContextOptions {
  /** every legacy document of the scope; the first one decides the default scope */
  readonly documents?: readonly LegacyDocument[];
  readonly scope?: MigrationScope;
  readonly stateRoot?: string;
  readonly plannedAt?: string;
  readonly contractRevision?: string;
  readonly migrates?: ConvertContext["migrates"];
  readonly retainedPath?: ConvertContext["retainedPath"];
}

/** one legacy document taken through a kind migration */
export type MigrationRun<Kind extends DocumentKind> =
  | {
      readonly status: "converted";
      /** the converter's typed input */
      readonly input: DocumentInput<Kind>;
      /** canonical MDCX bytes `encodeDocument` wrote */
      readonly source: string;
      /** the source decoded back at its `.mdcx` successor path */
      readonly document: DecodedDocument<Kind>;
      readonly residue: readonly Residue[];
      readonly legacyFacts: ParityFacts;
      readonly convertedFacts: ParityFacts;
      /** legacy facts neither the document nor the residue accounts for */
      readonly missing: MissingFacts;
      /** {@link missing} flattened as the planner reports it */
      readonly unexplained: readonly string[];
    }
  | {
      readonly status: "unconvertible";
      readonly residue: readonly Residue[];
    };

/**
 * builds a conversion context for a spec
 * @param options documents of the scope and any field to override
 * @returns a context whose `migrates` accepts every listed document a kind accepts, and whose `retainedPath` is the planner's
 */
export function context(options: ContextOptions = {}): ConvertContext {
  const listed = options.documents ?? [];
  const documents = new Map(listed.map((document) => [document.path, document] as const));
  const scope = options.scope ?? scopeOf(listed[0]?.path ?? "");

  return {
    stateRoot: options.stateRoot ?? FIXTURE_ROOT,
    scope,
    documents,
    migrates:
      options.migrates ??
      ((path) => {
        const document = documents.get(path);

        return document !== undefined && classify(document).status === "supported";
      }),
    retainedPath:
      options.retainedPath ?? ((path) => retainedPath(scope, path) ?? path),
    plannedAt: options.plannedAt ?? PLANNED_AT,
    contractRevision: options.contractRevision ?? CONTRACT_REVISION,
  };
}

/**
 * wraps inline legacy text as a legacy document
 * @param path state-root-relative `.md` path
 * @param source Markdown text
 * @returns the document with its bytes and hash
 */
export function legacy(path: string, source: string): LegacyDocument {
  return toLegacyDocument(path, new TextEncoder().encode(source));
}

/**
 * reads one legacy document from the synthetic fixture root
 * @param path path relative to the fixture root
 * @returns the document with its exact bytes and hash
 */
export function fixture(path: string): LegacyDocument {
  return toLegacyDocument(path, new Uint8Array(readFileSync(`${FIXTURE_ROOT}${path}`)));
}

/**
 * converts one legacy document, encodes it canonically, decodes it back, and checks parity
 * @param migration kind migration under test
 * @param document legacy document
 * @param scope conversion context; defaults to a context holding only the document
 * @returns the decoded document with its residue and missing facts, or the unconvertible residue
 * @throws {StateValidationFailure} when the converter's input does not encode or its output does not decode, which is a converter defect
 */
export function runMigration<Kind extends DocumentKind>(
  migration: KindMigration<Kind>,
  document: LegacyDocument,
  scope: ConvertContext = context({ documents: [document] }),
): MigrationRun<Kind> {
  const conversion = migration.convert(document, scope);

  if (conversion.status === "unconvertible") {
    return { status: "unconvertible", residue: conversion.residue };
  }

  const source = encodeDocument(migration.kind, conversion.input);
  const decoded = decodeDocument(source, migration.kind, `${document.path}cx`);

  if (decoded.status === "invalid") throw new StateValidationFailure(decoded.issues);

  const legacyFacts = migration.legacyFacts(document);
  // the planner's parity path: facts from the decoded live and history documents, residue only where its node exists
  const history = conversion.history && decodeDocument(encodeDocument("history", conversion.history.input), "history", conversion.history.path);

  if (history?.status === "invalid") throw new StateValidationFailure(history.issues);

  const historyDocument = history && conversion.history ? { path: conversion.history.path, decoded: history.document } : undefined;
  const rootEvidence = conversion.rootEvidence?.length ? decodedRootEvidence(scope, conversion.rootEvidence) : new Map<string, string>();
  const convertedFacts = placedFacts(migration as unknown as KindMigration, decoded.document as unknown as DecodedDocument<DocumentKind>, historyDocument?.decoded, { rootEvidence });
  const placed = placedResidue(conversion.residue, historyDocument, conversion.approvals ?? [], `${scope.scope}/approvals.mdcx`);

  return {
    status: "converted",
    input: conversion.input,
    source,
    document: decoded.document,
    residue: conversion.residue,
    legacyFacts,
    convertedFacts,
    missing: compareFacts(legacyFacts, convertedFacts, placed),
    unexplained: unexplainedFacts(legacyFacts, convertedFacts, placed),
  };
}

/** a minimal legacy stream root the evidence a file moves into it is appended to */
const STREAM_ROOT = (workId: string): string =>
  `# State\n\n- State role: \`root\`\n- Work ID: \`${workId}\`\n- Phase: \`working\`\n- Updated: \`2026-01-14T07:00:00Z\`\n- Plan revision: \`1\`\n- Written under: \`0a1b2c3d\`\n- Sync state: Not started.\n- Review state: Not started.\n- State revision: \`2\`\n`;

/**
 * the planner's stream-root path for evidence a file moves out: a synthetic
 * root converted, given the evidence nodes, encoded, and decoded back
 * @param scope the file's converter context
 * @param evidence the evidence nodes the conversion moves into the root
 * @returns the decoded root's evidence nodes, ref to summary
 */
function decodedRootEvidence(scope: ConvertContext, evidence: readonly EvidenceOutput[]): ReadonlyMap<string, string> {
  const root = legacy(`${scope.scope}/state.md`, STREAM_ROOT(scope.scope.split("/")[1] ?? "stream"));
  const conversion = streamMigration.convert(root, scope);

  if (conversion.status === "unconvertible") throw new Error(`the synthetic stream root does not convert: ${JSON.stringify(conversion.residue)}`);

  const content = encodeDocument("stream", { ...conversion.input, blocks: [...conversion.input.blocks, ...evidence] } as DocumentInput<"stream">);
  const decoded = decodeDocument(content, "stream", `${scope.scope}/state.mdcx`);

  if (decoded.status === "invalid") throw new StateValidationFailure(decoded.issues);

  return rootEvidenceOf(decoded.document as unknown as DecodedDocument<DocumentKind>);
}

/**
 * derives the migration scope that owns a state-root-relative path
 * @param path state-root-relative path
 * @returns `works/<id>`, `archive/<id>`, or `""` for globals
 */
function scopeOf(path: string): MigrationScope {
  const [root, id] = path.split("/");

  if ((root === "works" || root === "archive") && id && path.includes("/", root.length + 1)) {
    return `${root}/${id}`;
  }

  return "";
}
