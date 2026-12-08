import type {
  DecodedDocument,
  DocumentInput,
  EntityBlockInput,
} from "../../../../scripts/state-codec.ts";
import type { DocumentKind } from "../../../../scripts/state-model.ts";

/** where a stream or archive scope keeps retained legacy copies and its marker, relative to the scope folder */
export const LEGACY_FOLDER = "artifacts/legacy-state";

/** the marker recording that a migration began a scope and how far it got */
export const MARKER_NAME = "MIGRATION.json";

/** the global scope's marker: the state root has no `artifacts/`, so it sits with the global history documents */
export const GLOBAL_MARKER = `legacy/${MARKER_NAME}`;

/** one migration scope: a stream, an archived stream, or `""` for the state-root documents outside every stream */
export type MigrationScope = `works/${string}` | `archive/${string}` | "";

/** one legacy Markdown state document exactly as read from disk */
export interface LegacyDocument {
  /** state-root-relative `.md` path */
  readonly path: string;
  /** the exact bytes */
  readonly bytes: Uint8Array;
  /** utf8 text of the bytes */
  readonly source: string;
  /** hex SHA-256 of the bytes */
  readonly sha256: string;
}

/** why a piece of legacy content did not reach the MDCX document */
export type ResidueReason =
  /** a section the kind's schema has no place for */
  | "unmapped_section"
  /** a field the kind's schema has no place for */
  | "unmapped_field"
  /** a value the schema refuses and the converter must not invent */
  | "invalid_value"
  /** evidence whose binding the legacy text never recorded; kept with `validity: unknown` */
  | "unbound_evidence"
  /** a link to a document that will not exist as MDCX */
  | "unresolved_link"
  /** a whole file no kind migration accepts: ad hoc notes, AppleDouble metadata */
  | "unsupported_document"
  /** a schema-required value the legacy file never stated, filled from recorded evidence or the schema's explicit unrecorded value */
  | "derived_field";

/** what a migration reports beyond the plain mapping: legacy content the schema cannot carry, retained verbatim and never dropped silently, or a value it filled that the legacy file never stated */
export interface Residue {
  /** state-root-relative legacy path */
  readonly path: string;
  /** heading path or `L<start>-L<end>` inside the legacy file */
  readonly locator: string;
  readonly reason: ResidueReason;
  /** one sentence for the migration report */
  readonly detail: string;
  /** the attribute the residue concerns: the field a derivation filled, or the property that lost a legacy value */
  readonly field?: string;
  /** the legacy values the residue concerns, as written: the values the property lost, or the spelling a derived value was read from */
  readonly values?: readonly string[];
  /** parity facts this residue accounts for, so their loss is explained */
  readonly facts?: readonly string[];
  /** the node the content went to instead; absent when it stays only in the retained legacy file */
  readonly placement?: Placement;
}

/** where content the live document cannot hold went instead (option E, D6) */
export interface Placement {
  /**
   * `unverified`: a node type in the unverified form; `history-node`: a node
   * type in its normal form inside a history document; `raw`: a raw node;
   * `approval`: a legacy approval node
   */
  readonly form: "unverified" | "history-node" | "raw" | "approval";
  /** state-root-relative `.mdcx` document holding the node */
  readonly path: string;
  readonly ref: string;
}

/** a history document one conversion yields beside the live one */
export interface HistoryOutput {
  /** `<scope>/legacy/<scope-relative legacy path>.mdcx`, or `legacy/<path>.mdcx` for a global */
  readonly path: string;
  readonly input: DocumentInput<"history">;
}

/** a node for the stream's `approvals.mdcx`; its links are relative to that file */
export type ApprovalOutput = EntityBlockInput<"approvals", "approval">;

/** an actor node the outputs link, merged by ref into the state root's `actors.mdcx` */
export type ActorOutput = EntityBlockInput<"actors", "actor">;

/** an evidence node for the stream's root `state.mdcx`, which this document's links name */
export type EvidenceOutput = EntityBlockInput<"stream", "evidence">;

/** what any conversion may yield besides the live document */
export interface SideOutputs {
  readonly history?: HistoryOutput;
  readonly approvals?: readonly ApprovalOutput[];
  readonly actors?: readonly ActorOutput[];
  readonly rootEvidence?: readonly EvidenceOutput[];
}

/**
 * facts that must survive migration, each a stable normalized string;
 * the legacy side comes from an independent line scan, the MDCX side from the decoded document
 */
export interface ParityFacts {
  /** `<family>:<id>`, e.g. `task:DSC01`, `criterion:sc-1`, `event:<ts>|<type>|<subject>`, `record:D6`, `row:<work-id>` */
  readonly ids: readonly string[];
  /** `<family>:<id>=<status>` in the schema's vocabulary */
  readonly statuses: readonly string[];
  /** `<relation>:<from>-><to>`, e.g. `depends:task:EXP01->task:INS02` */
  readonly edges: readonly string[];
  /** `<family>:<id>~<normalized evidence text or locator uri>` */
  readonly evidence: readonly string[];
  /** normalized state-root-relative link target `path.mdcx[#ref]`, legacy `.md` rewritten */
  readonly links: readonly string[];
}

/** what the scope's converters need beyond the document being converted */
export interface ConvertContext {
  readonly stateRoot: string;
  readonly scope: MigrationScope;
  /** every legacy document of the scope, by state-root-relative path */
  readonly documents: ReadonlyMap<string, LegacyDocument>;
  /** whether a legacy path will exist as MDCX after this migration */
  readonly migrates: (legacyPath: string) => boolean;
  /** state-root-relative path where a legacy file is retained verbatim, for degraded evidence locators */
  readonly retainedPath: (legacyPath: string) => string;
  /** ISO-8601 instant the plan was made; the only clock a converter may read */
  readonly plannedAt: string;
  /** the state contract revision the migration rewrites documents against, as a root's `writtenUnder` spells it */
  readonly contractRevision: string;
}

/** a converter's result for one legacy document */
export type Conversion<Kind extends DocumentKind = DocumentKind> = (
  | {
      readonly status: "converted";
      readonly kind: Kind;
      /** typed document the engine encodes with `encodeDocument` */
      readonly input: DocumentInput<Kind>;
      readonly residue: readonly Residue[];
    }
  | {
      readonly status: "unconvertible";
      /** why; at least one entry */
      readonly residue: readonly Residue[];
    }
) &
  SideOutputs;

/** the scope's other decoded outputs a document's facts may point into */
export interface ParityOutputs {
  /** the stream root's evidence nodes: ref to summary */
  readonly rootEvidence?: ReadonlyMap<string, string>;
}

/** the migration of one document kind */
export interface KindMigration<Kind extends DocumentKind = DocumentKind> {
  readonly kind: Kind;
  /** maps one legacy document onto the kind's `z.input` shape, never inventing a value */
  convert(document: LegacyDocument, context: ConvertContext): Conversion<Kind>;
  /** scans the legacy text for the facts that must survive, independently of `convert`'s parser */
  legacyFacts(document: LegacyDocument): ParityFacts;
  /** reads the same facts back from the decoded MDCX document, following links into the scope's other decoded outputs */
  convertedFacts(document: DecodedDocument<Kind>, outputs?: ParityOutputs): ParityFacts;
}
