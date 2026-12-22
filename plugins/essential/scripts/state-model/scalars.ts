import { z } from "zod@4.6.7";

/** schema identifier every state document carries in its front matter */
export const SCHEMA_ID = "essential.state/v1";

/** where a work stream stands: a pipeline step, listed in order, or `parked`, which sets the stream aside off the pipeline */
export const Phase = z.enum([
  "planned",
  "working",
  "reviewing",
  "completed",
  "archived",
  /** left live work unfinished, with a parking node recording why and the phase it left */
  "parked",
]);

/** finding priority used by review dispositions */
export const Severity = z.enum(["P0", "P1", "P2", "P3"]);

/** non-empty single-line or prose value */
export const Text = z.string().trim().min(1);

/** spellings that name nothing, including bare dashes */
const PLACEHOLDERS = new Set(["-", "–", "—", "none", "n/a", "tbd", "todo"]);

/**
 * a value a reader must be able to chase, so placeholder spellings are rejected
 * (an unnamed blocker or owner cannot be acted on)
 */
export const Statement = Text.refine(
  (value) => !PLACEHOLDERS.has(value.toLowerCase()),
  { message: "placeholder values are not a statement" },
);

/** UTC ISO-8601 instant such as `2026-12-05T23:50:47Z` */
export const Timestamp = z.iso.datetime().brand<"Timestamp">();

/** ISO-8601 calendar date such as `2026-12-05` */
export const CalendarDate = z.iso.date().brand<"CalendarDate">();

/** lowercase SHA-256 hex digest */
export const Sha256 = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .brand<"Sha256">();

/**
 * a receipt hash: `<tag>:<hex>` as the tools write it, where the tag names the
 * canonical form and algorithm (`references/state-format.md` owns the tags), or
 * a legacy untagged SHA-256 hex, which is read as written and never verified;
 * a `sha256` digest has exactly 64 hex digits
 */
export const ReceiptHash = z.union([
  Sha256,
  z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*:(?:sha256:[a-f0-9]{64}|(?!sha256:)[a-z0-9-]+:[a-f0-9]+)$/)
    .brand<"TaggedHash">(),
]);

/**
 * a whole-file receipt hash: `file:sha256:<hex>` as the tools write it, or a
 * legacy untagged SHA-256 hex; approvals and materializations bind whole files,
 * so a node or unknown tag there is refused rather than silently unmatched
 */
export const FileReceiptHash = z.union([
  Sha256,
  z
    .string()
    .regex(/^file:sha256:[a-f0-9]{64}$/)
    .brand<"TaggedHash">(),
]);

/** lowercase kebab-case identity such as a Work ID, domain, or agent name */
export const Slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .brand<"Slug">();

/** absolute http(s) URL */
export const Url = z.url({ protocol: /^https?$/ }).brand<"Url">();

/** `<plugin>:<skill>` capability or reserved actor (`pm`, `user`, `worker:<role>`) */
export const CapabilityId = z
  .string()
  .regex(
    /^(?:pm|user|[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9-]+)*)$/,
  )
  .brand<"CapabilityId">();

/**
 * immutable revision: a git commit hash, a jj change id, or a numeric revision;
 * a git hash runs from 7 hex digits, git's default abbreviation, to 64, a full
 * SHA-256 object id; a jj change id runs from 8 letters, the shortest prefix
 * accepted so an abbreviation stays unambiguous, to 32, the full id
 */
export const Revision = z.union([
  z
    .string()
    .regex(/^(?:[0-9a-f]{7,64}|[k-z]{8,32})$/)
    .brand<"Revision">(),
  z.int().positive(),
]).meta({ examples: ["de45d685", 7] });

/** a schemeless path or an http(s) URL; any other scheme is unsafe to render as a link */
export const Uri = z.union([
  Url,
  z
    .string()
    .regex(/^(?![A-Za-z][A-Za-z0-9+.-]*:)\S+$/)
    .brand<"Path">(),
]);

// --- REFERENCES --- //

/** document-local MDCX ref grammar, kept for slug-suffixed entity refs */
const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const ORDINAL = "[1-9][0-9]*";
const TASK_ID = "[A-Z]{3}(?:0[1-9]|[1-9][0-9])?";

/** ref patterns of every entity family; MDCX refs allow only `[A-Za-z0-9_-]` */
export const REF = {
  task: new RegExp(`^task-${TASK_ID}$`),
  parentTask: /^task-[A-Z]{3}$/,
  criterion: new RegExp(`^sc-${ORDINAL}$`),
  event: new RegExp(`^event-${ORDINAL}-${ORDINAL}$`),
  revision: new RegExp(`^(?:plan|charter)-${ORDINAL}$`),
  question: new RegExp(`^q-${ORDINAL}$`),
  backlog: new RegExp(`^backlog-${ORDINAL}$`),
  history: new RegExp(`^history-${ORDINAL}$`),
  journalEntry: new RegExp(`^journal-\\d{4}-\\d{2}-\\d{2}-${SLUG}$`),
  stream: new RegExp(`^stream-${SLUG}$`),
  slug: new RegExp(`^${SLUG}$`),
  prefixed: (prefix: string): RegExp => new RegExp(`^${prefix}-${SLUG}$`),
  singleton: (name: string): RegExp => new RegExp(`^${name}$`),
  reviewArea:
    /^(?:alignment|correctness|security|quality|testing|docs|style|[a-z0-9]+-[a-z0-9]+(?:-[a-z0-9]+)*)$/,
} as const;

/** canonical review area or a plugin-namespaced `<plugin>-<area>` */
export const ReviewAreaName = z
  .string()
  .regex(REF.reviewArea)
  .brand<"ReviewAreaName">();

/** ref of a task entity: `task-ABC` or `task-ABC01` */
export const TaskRef = z.string().regex(REF.task).brand<"TaskRef">();

/** ref of a top-level task entity: `task-ABC` */
export const ParentTaskRef = z
  .string()
  .regex(REF.parentTask)
  .brand<"ParentTaskRef">();

/** relative link to a state document, optionally to one ref inside it */
export const DocumentLink = z
  .string()
  .regex(
    /^(?:\.\.\/)*(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.mdcx(?:#[A-Za-z0-9_-]+)?$/,
  )
  .meta({ examples: ["decisions/billing.mdcx"] })
  .brand<"DocumentLink">();

/** link from a stream document to one task in the root `state.mdcx` */
export const TaskLink = z
  .string()
  .regex(new RegExp(`^(?:\\.\\./)?state\\.mdcx#task-${TASK_ID}$`))
  .brand<"TaskLink">();

/** link to one success criterion in the stream's `goal.mdcx` */
export const CriterionLink = z
  .string()
  .regex(new RegExp(`^(?:\\.\\./)?goal\\.mdcx#sc-${ORDINAL}$`))
  .brand<"CriterionLink">();

/** a relative path to a `.mdcx` document, as {@link DocumentLink} spells it */
const DOCUMENT_PATH =
  "(?:\\.\\./)*(?:[A-Za-z0-9_][A-Za-z0-9_.-]*/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\\.mdcx";

/**
 * a link to one node of one type: `#<ref>` inside the linking document, or
 * `<relative path>#<ref>` in another
 * @param ref the target node type's ref pattern source, without anchors
 * @returns the link pattern
 */
const nodeLink = (ref: string): RegExp =>
  new RegExp(`^(?:${DOCUMENT_PATH})?#${ref}$`);

/** link to one approval node in the stream's `approvals.mdcx`, relative to the linking document */
export const ApprovalLink = z
  .string()
  .regex(new RegExp(`^(?:\\.\\./)*approvals\\.mdcx#approval-${SLUG}$`))
  .brand<"ApprovalLink">();

/** link to one actor node in the state root's `actors.mdcx`, relative to the linking document */
export const ActorLink = z
  .string()
  .regex(new RegExp(`^(?:\\.\\./)*actors\\.mdcx#${SLUG}$`))
  .brand<"ActorLink">();

/** link to one evidence node: `#ev-<slug>` in the same document or `<path>#ev-<slug>` */
export const EvidenceLink = z
  .string()
  .regex(nodeLink(`ev-${SLUG}`))
  .meta({ examples: ["state/001-evidence.mdcx#ev-tests"] })
  .brand<"EvidenceLink">();

/** link to one direction node a later direction replaces */
export const DirectionLink = z
  .string()
  .regex(nodeLink(`direction-${SLUG}`))
  .brand<"DirectionLink">();
