/**
 * plans a legacy-Markdown → MDCX migration of one state root: discovers each
 * scope's legacy files, converts them through the kind registry, proves parity,
 * orders the commits, and replays them on a scratch skeleton for a verdict per scope
 * @module
 */

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";

import {
  decodeAnyDocument,
  describeIssue,
  documentReferences,
  encodeDocument,
  isLegacyStatePath,
  kindForPath,
  resolveLink,
  scopeFiles,
} from "../../../../scripts/state-codec.ts";
import { checkStateTransaction } from "../../../../scripts/state-transaction.ts";
import { ACTORS_PATH, actorsDocument } from "./actors.ts";
import { notMarkdown } from "./kinds/coverage.ts";
import { notesHistory } from "./kinds/generic.ts";
import { sweepEvidence } from "./kinds/journal.ts";
import { metadataOf, readLegacyMarkdown } from "./legacy-markdown.ts";
import { checkScope, parkedLeaseIssue } from "./writer.ts";

import type {
  AnyDecodedDocument,
  DecodedDocument,
  DocumentInput,
} from "../../../../scripts/state-codec.ts";
import type { DocumentKind } from "../../../../scripts/state-model.ts";
import type {
  ActorOutput,
  ApprovalOutput,
  Conversion,
  ConvertContext,
  EvidenceOutput,
  KindMigration,
  LegacyDocument,
  MigrationScope,
  ParityFacts,
  ParityOutputs,
  Residue,
} from "./contract.ts";
import { GLOBAL_MARKER, LEGACY_FOLDER, MARKER_NAME } from "./contract.ts";
import { placedFacts, placedResidue, rootEvidenceOf } from "./parity.ts";

/** the kind migrations by kind; a kind without one leaves its documents unsupported */
export type MigrationRegistry = {
  readonly [Kind in DocumentKind]?: KindMigration<Kind>;
};

/**
 * compares parity facts
 * @returns every legacy fact neither the converted document nor the residue accounts for
 */
export type ParityCheck = (
  legacy: ParityFacts,
  converted: ParityFacts,
  residue: readonly Residue[],
) => readonly string[];

/** the journal `sweep` event the migration appends to each stream (D7) */
export interface SweepEvent {
  readonly at: string;
  readonly summary: string;
  readonly backupDir: string;
  /** the approved plan digest; the event is appended at apply time because the plan cannot hold bytes citing its own digest */
  readonly planDigest: string;
}

/** appends the sweep event to a converted journal input */
export type AppendSweepEvent = (
  input: DocumentInput<"journal">,
  event: SweepEvent,
) => DocumentInput<"journal">;

/** what the planner takes from layer-3 helpers, injected so tests can fake them */
export interface PlanDependencies {
  readonly registry: MigrationRegistry;
  readonly parity: ParityCheck;
  readonly appendSweepEvent: AppendSweepEvent;
  /** the state contract revision a root that never recorded `Written under` is stamped with, from `stateContractRevision` in `state-bootstrap.ts` */
  readonly contractRevision: string;
}

/** what one plan is made from */
export interface PlanOptions {
  /** absolute state root */
  readonly stateRoot: string;
  /** absolute backup directory the plan cites */
  readonly backupDir: string;
  /** ISO-8601 instant fixed for the whole migration (D8) */
  readonly plannedAt: string;
  readonly dependencies: PlanDependencies;
}

/** one legacy file a scope retires */
export interface PlannedSource {
  /** state-root-relative path */
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  /** `unsupported` when no kind migration accepts the file (D6) */
  readonly status: "converted" | "unconvertible" | "unsupported";
  readonly kind?: DocumentKind;
  /** state-root-relative MDCX successor, when converted */
  readonly target?: string;
  readonly residue: readonly Residue[];
  /** legacy parity facts nothing accounts for; non-empty blocks the scope (D5) */
  readonly unexplained: readonly string[];
}

/** one file the scope's commit writes */
export type PlannedWrite =
  | { readonly path: string; readonly sha256: string; readonly content: string }
  /** a stream journal, whose final bytes carry the sweep event citing the plan digest (D7) */
  | { readonly path: string; readonly journal: DocumentInput<"journal"> }
  /** a stream root, whose final bytes carry the evidence node the sweep event links */
  | { readonly path: string; readonly stream: DocumentInput<"stream"> };

/** one file with its final bytes */
export interface MaterializedWrite {
  readonly path: string;
  readonly sha256: string;
  readonly content: string;
}

/** a plan digest stand-in for checks made before the digest exists; it only has to be a valid sha256 */
const PENDING_DIGEST = "0".repeat(64);

/** whether a scope may migrate */
export type ScopeVerdict =
  | { readonly status: "ready" }
  | {
      readonly status: "blocked";
      readonly reason:
        | "parity"
        | "invalid"
        | "migration_required"
        | "streams_blocked"
        /** journal evidence nodes whose stream root does not convert, so their links would dangle */
        | "dangling_evidence"
        /** a stream or archive folder with no `state.md`, so the stream transaction has no root to validate */
        | "missing_root"
        /** a parked stream a live lease holds, which relocating would move from under its session */
        | "leased"
        /** a legacy state document no kind migration converts, which retiring would lose from the typed state */
        | "unsupported_state";
      readonly issues: readonly string[];
    };

/** one scope of the plan */
export interface PlannedScope {
  readonly scope: MigrationScope;
  readonly type: "stream" | "archive" | "global";
  /** the stream folder a parked stream moves out of into this archive scope (option-E Q1), listed for approval */
  readonly relocatedFrom?: `works/${string}`;
  /** legacy files the scope retires, closure globals included (D1) */
  readonly sources: readonly PlannedSource[];
  /** documents the commit writes, in write order with the scope root last */
  readonly writes: readonly PlannedWrite[];
  readonly verdict: ScopeVerdict;
}

/** the full plan, stored as `plan.json` */
export interface MigrationPlan {
  readonly schema: "essential.state-migration-plan/v1";
  readonly stateRoot: string;
  readonly backupDir: string;
  readonly plannedAt: string;
  /** sha256 of the canonical legacy inventory, which names the default backup directory before the plan digest exists */
  readonly inputDigest: string;
  /** scopes in commit order */
  readonly scopes: readonly PlannedScope[];
  /** actor nodes the migrated documents link to, which `actors.mdcx` must hold before any stream scope commits */
  readonly actors?: readonly ActorOutput[];
  /** the `actors.mdcx` the actors pre-step writes (P3): its bytes' hash, and the hash of the one it replaces */
  readonly actorsDocument?: { readonly sha256: string; readonly before?: string };
}

/** the D6 report */
export interface MigrationReport {
  readonly kinds: Readonly<
    Record<string, { converted: number; unconvertible: number; residue: number }>
  >;
  readonly unsupported: number;
  readonly residue: readonly Residue[];
  readonly blocked: readonly { scope: MigrationScope; reason: string; issues: readonly string[] }[];
}

const PLAN_SCHEMA = "essential.state-migration-plan/v1";

/**
 * hex SHA-256 of bytes or text
 * @param content bytes or utf8 text
 * @returns lowercase hex digest
 */
export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * serializes a JSON value with object keys sorted at every depth
 * @param value JSON-compatible value
 * @returns canonical JSON text
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;

  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;

  return JSON.stringify(value);
}

/**
 * the digest the user approves
 * @param plan the plan
 * @returns sha256 of its canonical JSON
 */
export function planDigest(plan: MigrationPlan): string {
  return sha256(canonicalJson(plan));
}

/**
 * the scope-relative folder a stream or archive scope retains legacy files in (D4)
 * @param scope stream or archive scope
 * @returns state-root-relative folder
 */
export function legacyFolder(scope: MigrationScope): string {
  return `${scope}/${LEGACY_FOLDER}`;
}

/**
 * where a legacy file is retained verbatim inside its scope
 * @param scope owning scope
 * @param path state-root-relative legacy path
 * @returns the retained path, or undefined for globals, which the backup alone retains
 */
export function retainedPath(
  scope: MigrationScope,
  path: string,
): string | undefined {
  if (scope === "" || !path.startsWith(`${scope}/`)) return undefined;

  return `${legacyFolder(scope)}/${path.slice(scope.length + 1)}`;
}

/**
 * the marker path of a scope, which records an unfinished migration for the doctor
 * @param scope any scope
 * @returns state-root-relative `MIGRATION.json`
 */
export function markerPath(scope: MigrationScope): string {
  return scope === "" ? GLOBAL_MARKER : `${legacyFolder(scope)}/${MARKER_NAME}`;
}

/**
 * the root document a scope's commit writes last
 * @param scope the scope
 * @returns state-root-relative root path
 */
export function scopeRoot(scope: MigrationScope): string {
  return scope === "" ? "overview.mdcx" : `${scope}/state.mdcx`;
}

/**
 * lists the subfolders of a state-root folder
 * @param stateRoot absolute state root
 * @param folder `works` or `archive`
 * @returns sorted scope names
 */
function scopesUnder(stateRoot: string, folder: "works" | "archive"): MigrationScope[] {
  const absolute = join(stateRoot, folder);

  if (!lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory()) return [];

  return readdirSync(absolute, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${folder}/${entry.name}` as MigrationScope)
    .sort();
}

/**
 * every scope of a state root in commit order: streams, archives, then the globals (D1)
 * @param stateRoot absolute state root
 * @returns scopes
 */
export function discoverScopes(stateRoot: string): MigrationScope[] {
  return [...scopesUnder(stateRoot, "works"), ...scopesUnder(stateRoot, "archive"), ""];
}

/**
 * the parked streams of a state root, each moving into `archive/<id>` (option-E Q1): a legacy root
 * whose phase is `parked`, with no archive folder of the same Work ID already present
 * @param stateRoot absolute state root
 * @returns archive scope → the stream folder it moves out of
 */
export function parkedStreams(stateRoot: string): Map<MigrationScope, `works/${string}`> {
  const moves = new Map<MigrationScope, `works/${string}`>();

  for (const scope of scopesUnder(stateRoot, "works")) {
    const path = `${scope}/state.md`;
    const absolute = join(stateRoot, path);

    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) continue;

    let phase: string | undefined;

    try {
      phase = metadataOf(readLegacyMarkdown(readLegacy(stateRoot, path)), "Phase")?.value;
    } catch {
      continue;
    }

    const archive = `archive/${scope.slice("works/".length)}` as MigrationScope;

    if (phase?.trim().toLowerCase() === "parked" && !lstatSync(join(stateRoot, archive), { throwIfNoEntry: false }))
      moves.set(archive, scope as `works/${string}`);
  }

  return moves;
}

/**
 * maps a path in a relocated archive scope back to where it sits before the move
 * @param relocations archive scope → stream folder
 * @param path state-root-relative path in plan coordinates
 * @returns the path on disk before relocation
 */
export function beforeRelocation(relocations: ReadonlyMap<MigrationScope, string>, path: string): string {
  for (const [archive, works] of relocations) if (path.startsWith(`${archive}/`)) return `${works}${path.slice(archive.length)}`;

  return path;
}

/**
 * the relocations a plan lists
 * @param plan the plan
 * @returns archive scope → stream folder
 */
export function relocationsOf(plan: Pick<MigrationPlan, "scopes">): Map<MigrationScope, `works/${string}`> {
  return new Map(plan.scopes.flatMap(({ scope, relocatedFrom }) => (relocatedFrom ? [[scope, relocatedFrom] as const] : [])));
}

/**
 * the legacy files a scope retires: legacy state documents, ad hoc Markdown no kind owns, and AppleDouble siblings
 * @param stateRoot absolute state root
 * @param scope the scope
 * @returns sorted state-root-relative paths
 */
export function legacyFiles(stateRoot: string, scope: MigrationScope): string[] {
  const { entries, unrecognized } = scopeFiles(stateRoot, scope);
  const stray = unrecognized.filter((path) => {
    const name = posix.basename(path);

    return name.startsWith("._") || name.endsWith(".md");
  });

  return [...entries.filter(isLegacyStatePath), ...stray].sort();
}

/**
 * reads one legacy file
 * @param stateRoot absolute state root
 * @param path state-root-relative path
 * @returns the legacy document
 */
function readLegacy(stateRoot: string, path: string, disk: string = path): LegacyDocument {
  const bytes = new Uint8Array(readFileSync(join(stateRoot, disk)));

  return { path, bytes, source: new TextDecoder().decode(bytes), sha256: sha256(bytes) };
}

interface Converted {
  readonly source: PlannedSource;
  /** encoded content; a stream journal's carries a pending-digest sweep event */
  readonly content?: string;
  readonly decoded?: AnyDecodedDocument;
  /** a stream journal before its sweep event */
  readonly journal?: DocumentInput<"journal">;
  /** a stream root before the sweep's evidence node */
  readonly stream?: DocumentInput<"stream">;
  /** the encoded history document the file yields, converted or not, and its decoded nodes */
  readonly history?: { readonly path: string; readonly content: string; readonly decoded: DecodedDocument<"history"> };
  readonly approvals: readonly ApprovalOutput[];
  readonly actors: readonly ActorOutput[];
  readonly rootEvidence: readonly EvidenceOutput[];
  /** encode or decode failures of the side outputs; non-empty blocks the scope */
  readonly failures: readonly string[];
}

/**
 * encodes and decodes back the history document a conversion yields
 * @param conversion the conversion
 * @returns the encoded history, or why it failed
 */
function historyOf(conversion: Conversion): { history?: Converted["history"]; failures: string[] } {
  if (!conversion.history) return { failures: [] };

  const { path, input } = conversion.history;

  try {
    const content = encodeDocument("history", input);
    const decoded = decodeAnyDocument(content, "history", path);

    return decoded.status === "decoded"
      ? { history: { path, content, decoded: decoded.document as DecodedDocument<"history"> }, failures: [] }
      : { failures: [`${path}: ${decoded.issues.map(describeIssue).join("; ")}`] };
  } catch (error) {
    return { failures: [`${path}: ${String(error)}`] };
  }
}

/** what every planned source of one file records whatever its status */
type SourceBase = Pick<PlannedSource, "path" | "sha256" | "size">;

/** a conversion's side outputs: its encoded history, approvals, actors, root evidence, and their failures */
type ConvertedSides = Pick<Converted, "history" | "approvals" | "actors" | "rootEvidence" | "failures">;

/**
 * converts one legacy file through its kind migration, encodes, decodes back, and checks parity
 * @param document legacy file
 * @param context conversion context
 * @param options planner options
 * @returns the planned source plus the encoded content when converted
 */
function convertOne(
  document: LegacyDocument,
  context: ConvertContext,
  options: PlanOptions,
  rootEvidence: readonly EvidenceOutput[] = [],
): Converted {
  const base: SourceBase = { path: document.path, sha256: document.sha256, size: document.bytes.length };
  const target = document.path.endsWith(".md") ? `${document.path}cx` : undefined;
  const kind = target === undefined ? undefined : kindForPath(target);
  const migration = kind === undefined ? undefined : options.dependencies.registry[kind];

  // AppleDouble sidecars and binary bytes are no state document whatever their name
  if (!kind || !migration || target === undefined || notMarkdown(document)) return unsupportedConversion(document, context, base);

  const conversion = (migration as KindMigration).convert(document, context);
  const sides: ConvertedSides = {
    ...historyOf(conversion),
    approvals: conversion.approvals ?? [],
    actors: conversion.actors ?? [],
    rootEvidence: conversion.rootEvidence ?? [],
  };

  if (conversion.status === "unconvertible")
    return { ...sides, source: { ...base, kind, status: "unconvertible", residue: conversion.residue, unexplained: [] } };

  return encodeConversion({
    document,
    context,
    options,
    migration: migration as KindMigration,
    kind,
    target,
    base,
    sides,
    residue: conversion.residue,
    ...sweptInput(conversion.input, { kind, target, context, options, rootEvidence }),
  });
}

/**
 * appends what the scope's sweep adds to a converted document: the stream root takes the scope's evidence and the sweep's
 * evidence node, a stream journal takes the sweep event
 * @param converted the conversion's document input
 * @param where the document's kind, target, scope, planner options, and the evidence the scope's other files moved into the root
 * @returns the input to encode, and the journal or stream root before its sweep
 */
function sweptInput(
  converted: DocumentInput<DocumentKind>,
  where: {
    readonly kind: DocumentKind;
    readonly target: string;
    readonly context: ConvertContext;
    readonly options: PlanOptions;
    readonly rootEvidence: readonly EvidenceOutput[];
  },
): Pick<EncodeParams, "input" | "unswept"> {
  const { kind, target, context, options, rootEvidence } = where;
  const sweeps = kind === "journal" && context.scope.startsWith("works/");
  // the stream root holds the evidence node the sweep event links, written in the same transaction
  const holdsSweep =
    kind === "stream" && context.scope.startsWith("works/") && target === `${context.scope}/state.mdcx`;
  // the scope's other files link evidence nodes they moved into the stream root
  const root =
    kind === "stream" && target === `${context.scope}/state.mdcx` && rootEvidence.length
      ? (() => {
          const stream = converted as DocumentInput<"stream">;

          return { attributes: stream.attributes, blocks: [...stream.blocks, ...rootEvidence] } as DocumentInput<"stream">;
        })()
      : converted;
  const input = sweeps
    ? sweepJournal(root as DocumentInput<"journal">, PENDING_DIGEST, options)
    : holdsSweep
      ? sweepRoot(root as DocumentInput<"stream">, PENDING_DIGEST, options)
      : root;

  return {
    input,
    unswept: {
      ...(sweeps && { journal: root as DocumentInput<"journal"> }),
      ...(holdsSweep && { stream: root as DocumentInput<"stream"> }),
    },
  };
}

/**
 * plans a file no kind migration accepts: retained verbatim, its prose kept in a history document (D6)
 * @param document legacy file
 * @param context conversion context
 * @param base the file's planned-source identity
 * @returns the unsupported conversion
 */
function unsupportedConversion(document: LegacyDocument, context: ConvertContext, base: SourceBase): Converted {
  // a Markdown file no kind owns still keeps its prose in a history document (D6)
  const notes = notesHistory(document, context);

  return {
    ...historyOf({ status: "unconvertible", residue: notes.residue, ...(notes.history && { history: notes.history }) }),
    approvals: [],
    actors: [],
    rootEvidence: [],
    source: {
      ...base,
      status: "unsupported",
      unexplained: [],
      residue: [
        {
          path: document.path,
          locator: "L1",
          reason: "unsupported_document",
          detail: "no kind migration accepts this file; it is retained verbatim",
        },
        ...notes.residue,
      ],
    },
  };
}

/** a converted file's document input and everything its encoding and parity check need */
interface EncodeParams {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly options: PlanOptions;
  readonly migration: KindMigration;
  readonly kind: DocumentKind;
  readonly target: string;
  readonly base: SourceBase;
  readonly sides: ConvertedSides;
  /** the conversion's residue */
  readonly residue: readonly Residue[];
  /** the document input to encode, its sweep already appended */
  readonly input: DocumentInput<DocumentKind> | DocumentInput<"journal"> | DocumentInput<"stream">;
  /** the journal or stream root before its sweep, which a converted file keeps */
  readonly unswept: Pick<Converted, "journal" | "stream">;
}

/**
 * encodes a converted document, decodes it back, and checks its parity
 * @param params the converted file and its document input
 * @returns the converted file, or unconvertible when it does not encode or decode
 */
function encodeConversion(params: EncodeParams): Converted {
  const { document, context, options, migration, kind, target, base, sides, residue, input, unswept } = params;
  const failed = (detail: string): Converted => ({
    ...sides,
    source: {
      ...base,
      kind,
      status: "unconvertible",
      unexplained: [],
      residue: [...residue, { path: document.path, locator: "L1", reason: "invalid_value", detail }],
    },
  });
  let content: string;

  try {
    content = encodeDocument(kind, input as DocumentInput<typeof kind>);
  } catch (error) {
    return failed(`the converted document does not encode: ${String(error)}`);
  }

  const decoded = decodeAnyDocument(content, kind, target);

  if (decoded.status !== "decoded")
    return failed(`the encoded document does not decode: ${decoded.issues.map(describeIssue).join("; ")}`);

  // `decoded` was decoded as `kind`, the kind `migration` is registered under, so its
  // document is that migration's input; TypeScript cannot relate the 27-kind union
  // `AnyDecodedDocument` to `DecodedDocument<DocumentKind>` past its 25-member limit
  const unexplained = parityOf(document, migration, decoded.document as DecodedDocument<DocumentKind>, {
    ...sides,
    residue,
    scope: context.scope,
    options,
  });

  return {
    ...sides,
    source: { ...base, kind, target, status: "converted", residue, unexplained: [...unexplained] },
    content,
    decoded: decoded.document,
    ...unswept,
  };
}

/**
 * checks one converted file's parity against its decoded outputs
 * @param document the legacy file
 * @param migration its kind migration
 * @param decoded the decoded live document
 * @param sides the decoded history, approvals, residue, scope, and planner options
 * @param sides.history the decoded history document, when the file yields one
 * @param sides.approvals the approvals the conversion yields
 * @param sides.residue the conversion's residue
 * @param sides.scope the file's scope
 * @param sides.options planner options
 * @param outputs the scope's other decoded outputs the file links into
 * @returns the unexplained facts
 */
function parityOf(
  document: LegacyDocument,
  migration: KindMigration,
  decoded: DecodedDocument<DocumentKind>,
  sides: {
    readonly history?: Converted["history"];
    readonly approvals: readonly ApprovalOutput[];
    readonly residue: readonly Residue[];
    readonly scope: MigrationScope;
    readonly options: PlanOptions;
  },
  outputs: ParityOutputs = {},
): readonly string[] {
  return sides.options.dependencies.parity(
    migration.legacyFacts(document),
    placedFacts(migration, decoded, sides.history?.decoded, outputs),
    placedResidue(sides.residue, sides.history, sides.approvals, `${sides.scope}/approvals.mdcx`),
  );
}

/**
 * appends the sweep's evidence node, which the journal's sweep event links, to a stream root (D7)
 * @param input converted stream root
 * @param digest plan digest the evidence binds
 * @param options backup directory and clock
 * @param options.backupDir absolute backup directory
 * @param options.plannedAt the plan's clock
 * @returns the stream root with the node
 */
function sweepRoot(
  input: DocumentInput<"stream">,
  digest: string,
  options: Pick<PlanOptions, "backupDir" | "plannedAt">,
): DocumentInput<"stream"> {
  const evidence = sweepEvidence({
    at: options.plannedAt,
    summary: "Migrated legacy Markdown state to MDCX",
    backupDir: options.backupDir,
    planDigest: digest,
  });

  return { attributes: input.attributes, blocks: [...input.blocks, evidence] };
}

/**
 * appends the migration's sweep event to a stream journal (D7)
 * @param input converted journal
 * @param digest plan digest the event cites
 * @param options backup directory, clock, and the injected appender
 * @param options.backupDir absolute backup directory
 * @param options.plannedAt the plan's clock
 * @param options.dependencies injected helpers
 * @returns the journal with the event
 */
function sweepJournal(
  input: DocumentInput<"journal">,
  digest: string,
  options: Pick<PlanOptions, "backupDir" | "plannedAt"> & {
    readonly dependencies: Pick<PlanDependencies, "appendSweepEvent">;
  },
): DocumentInput<"journal"> {
  return options.dependencies.appendSweepEvent(input, {
    at: options.plannedAt,
    summary: "Migrated legacy Markdown state to MDCX",
    backupDir: options.backupDir,
    planDigest: digest,
  });
}

/**
 * the final bytes of every write of a scope, the journal's sweep event citing the approved digest
 * @param plan the plan
 * @param scope planned scope
 * @param digest the plan digest
 * @param dependencies injected sweep appender
 * @returns writes in write order
 */
export function materializeWrites(
  plan: MigrationPlan,
  scope: PlannedScope,
  digest: string,
  dependencies: Pick<PlanDependencies, "appendSweepEvent">,
): MaterializedWrite[] {
  return scope.writes.map((write) => {
    const content =
      "journal" in write
        ? encodeDocument("journal", sweepJournal(write.journal, digest, { ...plan, dependencies }))
        : "stream" in write
          ? encodeDocument("stream", sweepRoot(write.stream, digest, plan))
          : write.content;

    return { path: write.path, sha256: sha256(content), content };
  });
}

/**
 * orders writes deeper paths first with the scope root last, as layer 2 orders a transaction
 * @param paths write paths
 * @param root scope root
 * @returns ordered paths
 */
export function writeOrder(paths: readonly string[], root: string): string[] {
  const depth = (path: string): number => path.split("/").length;
  const leaves = paths
    .filter((path) => path !== root)
    .sort((a, b) => depth(b) - depth(a) || (a < b ? -1 : a > b ? 1 : 0));

  return [...leaves, ...paths.filter((path) => path === root)];
}

interface Draft {
  scope: MigrationScope;
  sources: PlannedSource[];
  converted: Map<string, Converted>;
  verdict: ScopeVerdict;
}

/**
 * converts a scope's files, the stream root last so it takes the evidence nodes the others moved into it
 * @param scope the scope
 * @param documents the scope's legacy files by path
 * @param context conversion context
 * @param options planner options
 * @returns the conversions by path, in the files' order, and the scope's own verdict
 */
function convertScope(
  scope: MigrationScope,
  documents: ReadonlyMap<string, LegacyDocument>,
  context: ConvertContext,
  options: PlanOptions,
): Pick<Draft, "converted" | "verdict"> {
  const rootPath = scope === "" ? undefined : `${scope}/state.md`;
  const { results, root, evidence } = convertScopeFiles(scope, documents, context, options);
  const rechecked = recheckEvidenceParity(results, { root, documents, scope, options });
  const converted = new Map([...documents.keys()].map((path) => [path, rechecked.get(path)!] as const));

  return { converted, verdict: scopeVerdict({ scope, converted, root, rootPath, evidence }) };
}

/**
 * converts each of a scope's files, its charter first and its stream root last
 * @param scope the scope
 * @param documents the scope's legacy files by path
 * @param context conversion context
 * @param options planner options
 * @returns the conversions by path, the legacy stream root, and the evidence the other files moved into it
 */
function convertScopeFiles(
  scope: MigrationScope,
  documents: ReadonlyMap<string, LegacyDocument>,
  context: ConvertContext,
  options: PlanOptions,
): { results: Map<string, Converted>; root: LegacyDocument | undefined; evidence: EvidenceOutput[] } {
  const rootPath = scope === "" ? undefined : `${scope}/state.md`;
  const charterPath = scope === "" ? undefined : `${scope}/goal.md`;
  const results = new Map<string, Converted>();
  // a file the scope already converted migrates only when it converted: tasks link criteria only of a live charter
  const scoped: ConvertContext = {
    ...context,
    migrates: (path) => {
      const result = results.get(path);

      return result ? result.source.status === "converted" : context.migrates(path);
    },
  };
  const order = [...documents.keys()].sort(
    (a, b) => Number(b === charterPath) - Number(a === charterPath),
  );

  for (const path of order) {
    if (path !== rootPath) results.set(path, convertOne(documents.get(path)!, scoped, options));
  }

  const evidence = [...results.values()].flatMap(({ rootEvidence }) => rootEvidence);
  const root = rootPath === undefined ? undefined : documents.get(rootPath);

  if (root) results.set(root.path, convertOne(root, scoped, options, evidence));

  return { results, root, evidence };
}

/**
 * rechecks the evidence parity of each non-root file against the decoded stream root's evidence nodes
 * @param results the conversions by path
 * @param scoped the legacy stream root, the scope's legacy files, the scope, and planner options
 * @returns the conversions by path in the same order, each non-root file's unexplained facts rechecked
 */
function recheckEvidenceParity(
  results: ReadonlyMap<string, Converted>,
  scoped: {
    readonly root: LegacyDocument | undefined;
    readonly documents: ReadonlyMap<string, LegacyDocument>;
    readonly scope: MigrationScope;
    readonly options: PlanOptions;
  },
): Map<string, Converted> {
  const { root, documents, scope, options } = scoped;
  // a file's evidence links count only by the decoded stream-root nodes they name, so its evidence parity is checked once the root decoded
  const rootEvidence = rootEvidenceOf(root && (results.get(root.path)?.decoded as DecodedDocument<DocumentKind> | undefined));

  return new Map(
    [...results].map(([path, result]): [string, Converted] => {
      const migration = result.source.kind === undefined ? undefined : options.dependencies.registry[result.source.kind];

      if (path === root?.path || !result.decoded || !migration || !result.source.unexplained.some((fact) => fact.startsWith("evidence "))) return [path, result];

      const unexplained = parityOf(documents.get(path)!, migration as KindMigration, result.decoded as DecodedDocument<DocumentKind>, {
        ...result,
        residue: result.source.residue,
        scope,
        options,
      }, { rootEvidence });

      return [path, { ...result, source: { ...result.source, unexplained: [...unexplained] } }];
    }),
  );
}

/**
 * judges whether a converted scope may migrate
 * @param params the scope, its conversions in file order, its legacy stream root and that root's path, and the evidence bound for the root
 * @returns the scope's own verdict
 */
function scopeVerdict(params: {
  readonly scope: MigrationScope;
  readonly converted: ReadonlyMap<string, Converted>;
  readonly root: LegacyDocument | undefined;
  readonly rootPath: string | undefined;
  readonly evidence: readonly EvidenceOutput[];
}): ScopeVerdict {
  const { scope, converted, root, rootPath, evidence } = params;
  const unexplained = [...converted.values()].flatMap(({ source }) =>
    source.unexplained.map((fact) => `${source.path}: ${fact}`),
  );
  const approvals = approvalsDocument(scope, [...converted.values()].flatMap((entry) => entry.approvals));
  const failures = [
    ...[...converted.values()].flatMap(({ failures: list }) => list),
    ...(approvals.failure === undefined ? [] : [approvals.failure]),
  ];
  const rootStatus = root === undefined ? "missing" : converted.get(root.path)!.source.status;

  const unsupported = [...converted.values()].filter(({ source }) => source.status === "unsupported" && isLegacyStatePath(source.path));

  if (unsupported.length)
    return {
      status: "blocked",
      reason: "unsupported_state",
      issues: unsupported.map(({ source }) => `${source.path}: no kind migration converts this legacy state document`),
    };

  // evidence bound for a root that did not convert has no decoded node to verify against, so its parity cannot be checked: name the root instead
  if (evidence.length && rootStatus !== "converted")
    return {
      status: "blocked",
      reason: "dangling_evidence",
      issues: [
        `${evidence.length} evidence node(s) belong in ${scopeRoot(scope)}, whose legacy root is ${rootStatus}: ${
          root ? converted.get(root.path)!.source.residue.map(({ detail }) => detail).find(Boolean) ?? "" : "no state.md"
        }`,
      ],
    };

  if (unexplained.length) return { status: "blocked", reason: "parity", issues: unexplained };

  if (failures.length) return { status: "blocked", reason: "invalid", issues: failures };

  if (rootPath !== undefined && root === undefined)
    return {
      status: "blocked",
      reason: "missing_root",
      issues: [`${scope} has no state.md, so ${scopeRoot(scope)} cannot be written`],
    };

  return { status: "ready" };
}

/** what a plan reads before converting anything */
export interface LegacyInventory {
  /** archive scope → stream folder of each parked stream */
  readonly relocations: ReadonlyMap<MigrationScope, `works/${string}`>;
  /** legacy files by scope, in plan coordinates */
  readonly files: ReadonlyMap<MigrationScope, readonly string[]>;
  readonly legacy: ReadonlyMap<string, LegacyDocument>;
  /** sha256 of the canonical inventory, which names the default backup directory */
  readonly inputDigest: string;
}

/**
 * the legacy inventory a plan reads: its scopes in commit order, their files, and the input digest
 * @param stateRoot absolute state root
 * @param plannedAt the plan clock
 * @returns relocations, files by scope, documents by path, and the input digest
 */
export function legacyInventory(stateRoot: string, plannedAt: string): LegacyInventory {
  const relocations = parkedStreams(stateRoot);
  const moved = new Set(relocations.values());
  const discovered = discoverScopes(stateRoot).filter((scope) => !moved.has(scope as `works/${string}`));
  // a parked stream plans in archive coordinates, after the existing archives and before the globals (D1)
  const scopes = [
    ...discovered.filter((scope) => scope.startsWith("works/")),
    ...[...discovered.filter((scope) => scope.startsWith("archive/")), ...relocations.keys()].sort(),
    "" as MigrationScope,
  ];
  const files = new Map(
    scopes.map((scope) => {
      const from = relocations.get(scope);

      return [scope, from ? legacyFiles(stateRoot, from).map((path) => `${scope}${path.slice(from.length)}`) : legacyFiles(stateRoot, scope)] as const;
    }),
  );
  const inventory = [...files.values()]
    .flat()
    .map((path) => [path, readLegacy(stateRoot, path, beforeRelocation(relocations, path))] as const);
  const legacy = new Map(inventory);
  const inputDigest = sha256(
    canonicalJson({
      stateRoot,
      plannedAt,
      files: inventory.map(([path, document]) => [path, document.sha256]),
    }),
  );

  return { relocations, files, legacy, inputDigest };
}

/**
 * plans the migration of a state root
 * @param options state root, backup directory, clock, and injected helpers
 * @returns the plan, in commit order with a verdict per scope
 */
export function planMigration(options: PlanOptions): MigrationPlan {
  const { stateRoot } = options;
  const { relocations, files, legacy, inputDigest } = legacyInventory(stateRoot, options.plannedAt);
  const migrates = (path: string): boolean => {
    const kind = isLegacyStatePath(path) ? kindForPath(`${path}cx`) : undefined;

    return legacy.has(path) && kind !== undefined && options.dependencies.registry[kind] !== undefined;
  };
  const drafts: Draft[] = [...files.entries()]
    .filter(([, paths]) => paths.length)
    .map(([scope, paths]) => {
      const documents = new Map(paths.map((path) => [path, legacy.get(path)!] as const));
      const context: ConvertContext = {
        stateRoot,
        scope,
        documents,
        migrates,
        retainedPath: (path) => retainedPath(scope, path) ?? path,
        plannedAt: options.plannedAt,
        contractRevision: options.dependencies.contractRevision,
      };
      const { converted, verdict } = convertScope(scope, documents, context, options);

      return { scope, sources: [...converted.values()].map(({ source }) => source), converted, verdict };
    });

  moveGlobalClosure(drafts);

  // a root with no legacy state document holds no legacy state: migrating it would only stamp actors and markers on it
  if (drafts.every(({ sources }) => sources.every(({ status, path }) => status === "unsupported" && !isLegacyStatePath(path))))
    return { schema: PLAN_SCHEMA, stateRoot, backupDir: options.backupDir, plannedAt: options.plannedAt, inputDigest, scopes: [] };

  const actors = [
    ...new Map(
      drafts.flatMap(({ converted }) => [...converted.values()].flatMap((entry) => entry.actors)).map((actor) => [actor.ref, actor] as const),
    ).values(),
  ];
  const existingActors = existsSync(join(stateRoot, ACTORS_PATH)) ? readFileSync(join(stateRoot, ACTORS_PATH), "utf8") : undefined;
  const actorsContent = actorsDocument(existingActors, actors, options.plannedAt);
  const planned = replay(stateRoot, files, drafts, relocations, actorsContent);

  return {
    schema: PLAN_SCHEMA,
    stateRoot,
    backupDir: options.backupDir,
    plannedAt: options.plannedAt,
    inputDigest,
    scopes: planned,
    ...(actors.length && { actors }),
    ...(actorsContent !== undefined && {
      actorsDocument: { sha256: sha256(actorsContent), ...(existingActors !== undefined && { before: sha256(existingActors) }) },
    }),
  };
}

/**
 * the `actors.mdcx` bytes the actors pre-step writes, recomputed from the document it replaces (D8)
 * @param plan the plan
 * @param before the replaced document's text, or undefined when the root had none
 * @returns the content, or undefined when the plan writes no actors document
 */
export function materializeActors(plan: Pick<MigrationPlan, "actors" | "actorsDocument" | "plannedAt">, before: string | undefined): string | undefined {
  return plan.actorsDocument && actorsDocument(before, plan.actors ?? [], plan.plannedAt);
}

/**
 * moves every global document a stream's documents link to, transitively, into that stream's draft (D1)
 * @param drafts scope drafts in commit order; mutated
 */
function moveGlobalClosure(drafts: Draft[]): void {
  const global = drafts.find(({ scope }) => scope === "");

  if (!global) return;

  const byTarget = new Map(
    [...global.converted.entries()]
      .filter(([, entry]) => entry.source.target && entry.decoded)
      .map(([path, entry]) => [entry.source.target!, path] as const),
  );
  const linked = (entry: Converted): string[] =>
    entry.decoded && entry.source.target
      ? documentReferences(entry.decoded).flatMap(({ link }) => {
          const target = resolveLink(entry.source.target!, link)?.target;
          const path = target === undefined ? undefined : byTarget.get(target);

          return path === undefined ? [] : [path];
        })
      : [];

  for (const draft of drafts.filter(({ scope }) => scope.startsWith("works/"))) {
    const queue = [...draft.converted.values()].flatMap(linked);

    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const entry = global.converted.get(path);

      if (!entry) continue;

      global.converted.delete(path);
      global.sources = global.sources.filter((source) => source.path !== path);
      draft.converted.set(path, entry);
      draft.sources.push(entry.source);
      queue.push(...linked(entry));

      if (entry.source.unexplained.length && draft.verdict.status === "ready")
        draft.verdict = { status: "blocked", reason: "parity", issues: entry.source.unexplained };
    }
  }
}

/**
 * the documents a draft commits, in write order
 * @param draft scope draft
 * @returns planned writes
 */
function writesOf(draft: Draft): PlannedWrite[] {
  const entries = new Map(
    [...draft.converted.values()].flatMap((entry) =>
      entry.source.target && entry.content !== undefined ? [[entry.source.target, entry] as const] : [],
    ),
  );
  const sides = sideDocuments(draft);

  return writeOrder([...entries.keys(), ...sides.keys()], scopeRoot(draft.scope)).map((path): PlannedWrite => {
    const side = sides.get(path);

    if (side !== undefined) return { path, sha256: sha256(side), content: side };

    const { content, journal, stream } = entries.get(path)!;

    if (journal) return { path, journal };

    return stream ? { path, stream } : { path, sha256: sha256(content!), content: content! };
  });
}

/**
 * the documents a scope's conversions yield besides their live documents: one
 * history document per legacy file that left content for history, and the
 * stream's `approvals.mdcx` holding every legacy approval
 * @param draft scope draft
 * @returns encoded content by state-root-relative path
 */
function sideDocuments(draft: Pick<Draft, "scope" | "converted">): Map<string, string> {
  const entries = [...draft.converted.values()];
  const documents = new Map(
    entries.flatMap(({ history }) => (history ? [[history.path, history.content] as const] : [])),
  );
  const approvals = approvalsDocument(draft.scope, entries.flatMap((entry) => entry.approvals));

  if (approvals.content !== undefined) documents.set(approvals.path, approvals.content);

  return documents;
}

/**
 * encodes and decodes back the stream's `approvals.mdcx`
 * @param scope the scope
 * @param approvals the legacy approval nodes its conversions yield
 * @returns the path with the encoded content, or why it failed; neither when there is nothing to write
 */
function approvalsDocument(
  scope: MigrationScope,
  approvals: readonly ApprovalOutput[],
): { path: string; content?: string; failure?: string } {
  const path = `${scope}/approvals.mdcx`;

  if (!approvals.length) return { path };

  if (scope === "") return { path, failure: `${path}: only a stream or an archived stream holds approvals` };

  try {
    const content = encodeDocument("approvals", {
      attributes: { schema: "essential.state/v1", workId: scope.slice(scope.indexOf("/") + 1) },
      blocks: approvals,
    } as DocumentInput<"approvals">);
    const decoded = decodeAnyDocument(content, "approvals", path);

    return decoded.status === "decoded"
      ? { path, content }
      : { path, failure: `${path}: ${decoded.issues.map(describeIssue).join("; ")}` };
  } catch (error) {
    return { path, failure: `${path}: ${String(error)}` };
  }
}

/** what replaying each scope shares: the roots, the relocations, and the streams blocked so far */
interface ReplayContext {
  readonly stateRoot: string;
  /** scratch skeleton the replay commits onto */
  readonly scratch: string;
  readonly relocations: ReadonlyMap<MigrationScope, `works/${string}`>;
  /** stream and archive scopes blocked so far, which block the global scope after them */
  readonly blocked: string[];
}

/**
 * replays every ready scope's commit on a scratch skeleton of the state root, in commit order
 * @param stateRoot absolute state root
 * @param files legacy files by scope
 * @param drafts scope drafts in commit order
 * @param relocations archive scope → stream folder of each parked stream
 * @param actors the actors document the pre-step writes, when it writes one
 * @returns the planned scopes with their verdicts
 */
function replay(
  stateRoot: string,
  files: ReadonlyMap<MigrationScope, readonly string[]>,
  drafts: readonly Draft[],
  relocations: ReadonlyMap<MigrationScope, `works/${string}`> = new Map(),
  actors?: string,
): PlannedScope[] {
  const scratch = mkdtempSync(join(tmpdir(), "migrate-state-plan-"));

  try {
    skeleton(stateRoot, scratch, [...files.keys()], relocations);

    // the actors pre-step lands before any scope commits, so every scope checks against it
    if (actors !== undefined) writeFileSync(join(scratch, ACTORS_PATH), actors);

    const context: ReplayContext = { stateRoot, scratch, relocations, blocked: [] };

    return drafts.map((draft) => replayScope(context, draft));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * settles one scope's verdict, committing a still-ready scope onto the scratch skeleton
 * @param context the replay's shared state
 * @param draft the scope draft
 * @returns the planned scope with its verdict
 */
function replayScope(context: ReplayContext, draft: Draft): PlannedScope {
  const { stateRoot, relocations, blocked } = context;
  const writes = writesOf(draft);
  const type = draft.scope === "" ? "global" : draft.scope.startsWith("works/") ? "stream" : "archive";
  let verdict = draft.verdict;

  if (verdict.status === "ready" && type === "global" && blocked.length)
    verdict = { status: "blocked", reason: "streams_blocked", issues: [...blocked] };

  const leased = parkedLeaseIssue(stateRoot, { scope: draft.scope, relocatedFrom: relocations.get(draft.scope) });

  if (verdict.status === "ready" && leased) verdict = { status: "blocked", reason: "leased", issues: [leased] };
  if (verdict.status === "ready") verdict = commitOnScratch(context, draft, type, writes) ?? verdict;
  if (verdict.status === "blocked" && type !== "global") blocked.push(draft.scope);

  const relocatedFrom = relocations.get(draft.scope);

  return { scope: draft.scope, type, ...(relocatedFrom && { relocatedFrom }), sources: draft.sources, writes, verdict };
}

/**
 * replaces a ready scope's legacy files on the scratch skeleton with its documents, restoring them when the result fails its checks
 * @param context the replay's shared state
 * @param draft the scope draft
 * @param type the scope's type
 * @param writes the documents the commit writes
 * @returns the blocking verdict, or undefined when the commit checks clean
 */
function commitOnScratch(
  { stateRoot, scratch, relocations }: ReplayContext,
  draft: Draft,
  type: PlannedScope["type"],
  writes: readonly PlannedWrite[],
): ScopeVerdict | undefined {
  const pending = new Map([
    ...[...draft.converted.values()].flatMap(({ source, content }) =>
      source.target && content !== undefined ? [[source.target, content] as const] : [],
    ),
    ...sideDocuments(draft),
  ]);
  const documents = new Map(writes.map(({ path }) => [path, pending.get(path)!] as const));

  for (const { path } of draft.sources) rmSync(join(scratch, path), { force: true });

  const issues =
    type === "stream"
      ? checkStateTransaction({ workDirectory: join(scratch, draft.scope), documents })?.issues
      : checkScope(scratch, draft.scope, documents);

  if (issues?.length) {
    for (const { path } of draft.sources) cpSync(join(stateRoot, beforeRelocation(relocations, path)), join(scratch, path));

    return {
      status: "blocked",
      reason: issues.some(({ code }) => code === "migration_required") ? "migration_required" : "invalid",
      issues: issues.map(describeIssue),
    };
  }

  for (const [path, content] of documents) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), content);
  }

  return undefined;
}

/**
 * copies the state files of every scope into a scratch root: state documents, legacy files,
 * `lease.json`, and `state/checkpoints/`; never artifacts
 * @param stateRoot absolute state root
 * @param scratch absolute scratch root
 * @param scopes every scope
 */
function skeleton(
  stateRoot: string,
  scratch: string,
  scopes: readonly MigrationScope[],
  relocations: ReadonlyMap<MigrationScope, `works/${string}`>,
): void {
  for (const scope of scopes) {
    // a parked stream is replayed where apply moves it before its commit
    const source = relocations.get(scope) ?? scope;
    const copy = (path: string): void => {
      const from = join(stateRoot, path);
      const to = join(scratch, `${scope}${path.slice(source.length)}`);

      if (!lstatSync(from, { throwIfNoEntry: false })) return;

      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true });
    };

    for (const path of [...scopeFiles(stateRoot, source).entries, ...legacyFiles(stateRoot, source)]) copy(path);

    if (scope !== "") {
      mkdirSync(join(scratch, scope), { recursive: true });
      copy(`${source}/lease.json`);
      copy(`${source}/state/checkpoints`);
    }
  }
}

/**
 * summarizes the plan for `report.json` (D6)
 * @param plan the plan
 * @returns counts per kind and every residue item
 */
export function reportOf(plan: MigrationPlan): MigrationReport {
  const kinds: Record<string, { converted: number; unconvertible: number; residue: number }> = {};
  const sources = plan.scopes.flatMap(({ sources: list }) => list);

  for (const source of sources.filter(({ kind }) => kind)) {
    const entry = (kinds[source.kind!] ??= { converted: 0, unconvertible: 0, residue: 0 });

    entry[source.status === "converted" ? "converted" : "unconvertible"] += 1;
    entry.residue += source.residue.length;
  }

  return {
    kinds,
    unsupported: sources.filter(({ status }) => status === "unsupported").length,
    residue: sources.flatMap(({ residue }) => residue),
    blocked: plan.scopes.flatMap(({ scope, verdict }) =>
      verdict.status === "blocked" ? [{ scope, reason: verdict.reason, issues: verdict.issues }] : [],
    ),
  };
}
