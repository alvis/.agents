/**
 * the header tables and extractors of every kind the generic migration
 * converts: stream companions (working, plan, plan detail, revisions,
 * unresolved), records and their indexes, and the state-root documents
 */

import { posix } from "node:path";

import { actorLink, UNRECORDED, UNRECORDED_ACTOR } from "./coverage.ts";
import { genericMigration, instant, word } from "./generic.ts";
import {
  convertedRecordFacts,
  convertedTableFacts,
  legacyClaimIds,
  legacyQuestionIds,
  legacyRecordFacts,
  legacyRevisionIds,
  legacyTableFacts,
  legacyTrapIds,
  TABLE_ROWS,
} from "./row-facts.ts";
import { environment, revisions, traps, unresolved } from "./rows.ts";

import type { ApprovalOutput } from "../contract.ts";
import type { Extraction, FieldRule, GenericKind } from "./generic.ts";
import type { DocumentKind } from "../../../../../scripts/state-model.ts";

/** a field copied as written */
const text = (name: string): FieldRule => ({ name });

/** a timestamp field */
const at = (name: string): FieldRule => ({ name, value: instant });

/** a field the schema holds as a one-item list; the legacy text is never split, so nothing is lost or reordered */
const list = (name: string): FieldRule => ({ name, value: (value) => [value] });

/** the status word of a field like `` `accepted` (2026-11-30; …) `` */
const status: FieldRule = { name: "status", value: word };

/**
 * the Work ID a stream location states
 * @param document legacy file
 * @returns `{workId}` from `works/<id>/…` or `archive/<id>/…`
 */
function streamId(document: { path: string }): Record<string, unknown> {
  const id = /^(?:works|archive)\/([^/]+)\//.exec(document.path)?.[1];

  return id ? { workId: id } : {};
}

/**
 * the legacy approval a plan's `Approved:`/`Confirmed:` field records, as a node for `approvals.mdcx` (option-E Q5)
 * @param extraction the plan's extraction
 */
function planApproval(extraction: Extraction): void {
  const { markdown, document, context, original } = extraction;
  const stamp = markdown.metadata.find(({ key }) => /^(?:approved|confirmed)$/i.test(key.replace(/\*/g, "").trim()));

  if (!stamp || context.scope === "") return;

  const revision = /^\d+$/.exec(original["Plan revision"] ?? "")?.[0] ?? "legacy";
  const approvals = `${context.scope}/approvals.mdcx`;
  const subject = { uri: posix.relative(context.scope, document.path), hash: document.sha256 };
  const recordedAt = instant(stamp.value);
  const approver = /\bby (.+?)(?:\s+in session\b|\s+\(|;|$)/.exec(stamp.value)?.[1];

  delete original[stamp.key];
  extraction.approvals.push({
    type: "approval",
    ref: `approval-plan-${revision}`,
    attributes: {
      state: "legacy",
      subject,
      approver: actorLink(approvals, UNRECORDED),
      quote: `${stamp.key}: ${stamp.raw}`,
      ...(recordedAt !== stamp.value && { recordedAt }),
      origin: { source: subject, migratedAt: context.plannedAt, line: stamp.line, ...(approver && { original: { approver } }) },
    },
  } as ApprovalOutput);
  extraction.actors.push(UNRECORDED_ACTOR);
  extraction.residue.push({
    path: document.path,
    locator: `L${stamp.line}`,
    reason: "unmapped_field",
    detail: "the plan's approval words became a legacy approval node; the approver was never recorded",
    placement: { form: "approval", path: approvals, ref: `approval-plan-${revision}` },
  });
}

/**
 * gives a record whose header names no headline its title, which is the headline
 * @param extraction the record's extraction
 */
function recordHeadline(extraction: Extraction): void {
  const title = extraction.markdown.sections.find((section) => section.level === 1);

  if (extraction.attributes.headline === undefined && title) extraction.attributes.headline = title.title;
}

/**
 * reads the overview's `State systems` bullets onto `stateSystems`
 * @param extraction the overview's extraction
 */
function stateSystems(extraction: Extraction): void {
  const { markdown, coverage, attributes } = extraction;
  const section = markdown.sections.find(({ title }) => /^state systems$/i.test(title));
  const names: Readonly<Record<string, string>> = {
    "version-controlled documentation": "documentation",
    "local operational state": "operational",
    "external specification authority": "externalSpecification",
  };
  const systems: Record<string, string> = {};

  if (!section) return;

  for (const item of markdown.lists.filter(({ range }) => range.start > section.line && range.end <= section.range.end).flatMap(({ items }) => items)) {
    const match = /^([^:]+):\s*`?([a-z-]+)`?\s*$/.exec(item.raw);
    const name = match && names[match[1]!.trim().toLowerCase()];

    if (!name) continue;

    systems[name] = match[2]!;
    coverage.mark(item.range.start, item.range.end);
  }

  if (Object.keys(systems).length) attributes.stateSystems = systems;
}

/** a record's name and status, read from its legacy header and its decoded root */
const RECORD_FACTS = {
  legacy: (document: { readonly path: string; readonly source: string }) => legacyRecordFacts(document.path, document.source),
  converted: convertedRecordFacts,
};

/**
 * the id and status facts of a kind's table, read from the legacy lines and from the decoded rows and prose
 * @param shape the kind's table
 * @returns the kind's parity readers
 */
const tableRows = (shape: (typeof TABLE_ROWS)[keyof typeof TABLE_ROWS]) => ({
  legacy: (document: { readonly source: string }) => legacyTableFacts(document.source, shape),
  converted: (decoded: { readonly blocks: readonly unknown[] }) => convertedTableFacts(decoded as never, shape),
});

const RECORD_FIELDS: Readonly<Record<string, FieldRule>> = {
  headline: text("headline"),
  owner: text("owner"),
  created: at("created"),
  raised: at("created"),
  source: list("provenance"),
  provenance: list("provenance"),
  status,
};

const DECISION_FIELDS: Readonly<Record<string, FieldRule>> = {
  ...RECORD_FIELDS,
  affects: list("affects"),
  preserves: list("preserves"),
  supersedes: list("supersedes"),
  invalidates: list("invalidates"),
  "effective from": text("effectiveFrom"),
};

/** every kind the generic migration converts */
const SPECS: readonly GenericKind<DocumentKind>[] = [
  {
    kind: "working",
    derive: streamId,
    fields: {
      "work id": text("workId"),
      "working now": text("focus"),
      focus: text("focus"),
      "handback point": text("handback"),
      handback: text("handback"),
      "next action": text("nextAction"),
    },
  },
  { kind: "plan", derive: streamId, fields: { "work id": text("workId") }, extract: planApproval, facts: tableRows(TABLE_ROWS.plan) },
  { kind: "plan-detail", derive: streamId, fields: { "work id": text("workId") } },
  // `- Plan revision 2: …` leads a revisions file as a revision bullet, never a header field
  { kind: "revisions", derive: streamId, fields: { "work id": text("workId") }, rows: /revision\s*\d+/i, extract: revisions, legacyIds: legacyRevisionIds },
  { kind: "unresolved", derive: streamId, fields: { "work id": text("workId") }, extract: unresolved, legacyIds: legacyQuestionIds },
  { kind: "decision", fields: DECISION_FIELDS, extract: recordHeadline, facts: RECORD_FACTS },
  { kind: "proposal", fields: RECORD_FIELDS, extract: recordHeadline, facts: RECORD_FACTS },
  { kind: "design", fields: RECORD_FIELDS, extract: recordHeadline, facts: RECORD_FACTS },
  { kind: "change", fields: RECORD_FIELDS, extract: recordHeadline, facts: RECORD_FACTS },
  {
    kind: "record-index",
    derive: (document) => ({ records: posix.basename(document.path, ".md") }),
    fields: { "last reconciled": at("lastReconciled"), updated: at("lastReconciled") },
    facts: tableRows(TABLE_ROWS["record-index"]),
  },
  { kind: "overview", fields: { updated: at("updated") }, extract: stateSystems, facts: tableRows(TABLE_ROWS.overview) },
  { kind: "journals" },
  {
    kind: "retrospective",
    fields: {
      "work id": text("workId"),
      domain: text("domain"),
      started: text("started"),
      completed: at("completed"),
      summary: text("summary"),
    },
  },
  { kind: "backlogs", facts: tableRows(TABLE_ROWS.backlogs) },
  {
    kind: "backlog",
    derive: (document) => {
      const number = /backlog-(\d+)(?:-[^/]*)?\.md$/.exec(document.path)?.[1];

      return number ? { number: Number(number) } : {};
    },
    fields: {
      title: text("title"),
      summary: text("summary"),
      found: at("found"),
      source: text("source"),
      owner: text("owner"),
      status,
      tracker: text("tracker"),
    },
    extract: (extraction) => {
      const title = extraction.markdown.sections.find((section) => section.level === 1);

      if (extraction.attributes.title === undefined && title) extraction.attributes.title = title.title;
    },
  },
  {
    kind: "memory",
    derive: (document) => {
      const agent = /^memories\/([^/]+)\//.exec(document.path)?.[1];

      return agent ? { agent } : {};
    },
  },
  { kind: "environment", headerless: true, extract: environment, legacyIds: legacyClaimIds },
  { kind: "traps", headerless: true, extract: traps, legacyIds: legacyTrapIds },
  { kind: "review", fields: { updated: at("updated") } },
  {
    kind: "review-area",
    fields: { area: text("area"), "reviewed at": at("reviewedAt"), approval: text("approval") },
  },
];

/** the generic kind migrations by kind */
export const genericMigrations = Object.fromEntries(SPECS.map((spec) => [spec.kind, genericMigration(spec)] as const));
