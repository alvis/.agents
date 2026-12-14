/**
 * `essential.state/v1`: the executable authority for typed MDCX state documents.
 *
 * Every document kind is one Zod definition of its front-matter attributes and
 * the `state:<type>` entity blocks it may contain. The same schemas give the
 * TypeScript types (`z.infer` for validated output, `z.input` for writers) and,
 * being Standard Schema v1 validators, go straight into contextual-markdown's
 * `Mdcx.validate()` through {@link stateMdcxSchema}.
 */

import { z } from "zod@4.6.7";

import { actors, approvals } from "./state-model/authority.ts";
import { PROSE } from "./state-model/definition.ts";
import { HISTORY_PATHS, historyNodes } from "./state-model/history.ts";
import {
  backlog,
  backlogs,
  environment,
  journals,
  memory,
  overview,
  retrospective,
  traps,
} from "./state-model/project.ts";
import {
  change,
  decision,
  design,
  proposal,
  recordIndex,
} from "./state-model/records.ts";
import { review, reviewArea } from "./state-model/review.ts";
import {
  charter,
  discovery,
  evidenceLog,
  journal,
  plan,
  planDetail,
  revisions,
  stream,
  unresolved,
  working,
} from "./state-model/stream.ts";

import type {
  ActorAttributes,
  ApprovalAttributes,
} from "./state-model/authority.ts";
import type { FindingAttributes } from "./state-model/review.ts";
import type {
  Evidence,
  Locator,
  Origin,
  SpecificationProvenance,
} from "./state-model/provenance.ts";
import type { Phase } from "./state-model/scalars.ts";
import type {
  CompletionAttributes,
  TaskAttributes,
} from "./state-model/stream.ts";

export { SCHEMA_ID } from "./state-model/scalars.ts";
export { RecordStatus } from "./state-model/records.ts";

/** every live document kind; the history kind is derived from their node types */
const LIVE_DOCUMENTS = {
  overview,
  journals,
  retrospective,
  environment,
  traps,
  backlogs,
  backlog,
  memory,
  actors,
  charter,
  stream,
  plan,
  working,
  "plan-detail": planDetail,
  discovery,
  journal,
  "evidence-log": evidenceLog,
  revisions,
  unresolved,
  approvals,
  proposal,
  change,
  decision,
  design,
  "record-index": recordIndex,
  review,
  "review-area": reviewArea,
} as const;

type LiveNodes = {
  [Kind in keyof typeof LIVE_DOCUMENTS]: (typeof LIVE_DOCUMENTS)[Kind]["nodes"];
}[keyof typeof LIVE_DOCUMENTS];

type UnionToIntersection<Union> = (
  Union extends unknown ? (value: Union) => void : never
) extends (value: infer Intersection) => void
  ? Intersection
  : never;

/**
 * merges every live node rule by selector; a selector two kinds declare must
 * be the same rule, so one name never means two shapes
 * @returns every live node rule keyed by selector
 * @throws {Error} when two kinds declare different rules under one selector
 */
function liveNodes(): UnionToIntersection<LiveNodes> {
  const merged: Record<string, unknown> = {};

  for (const definition of Object.values(LIVE_DOCUMENTS)) {
    for (const [selector, rule] of Object.entries(definition.nodes)) {
      if (selector in merged && merged[selector] !== rule) {
        throw new Error(`${selector} names two different node rules`);
      }

      merged[selector] = rule;
    }
  }

  return merged as UnionToIntersection<LiveNodes>;
}

/** legacy content kept as history: raw, history-only, and unverified nodes */
const history = {
  root: "state:history",
  paths: HISTORY_PATHS,
  nodes: historyNodes(liveNodes()),
} as const;

/**
 * every state document kind, keyed by its MDCX root type; each definition's
 * `paths` names the state-root locations it describes
 */
export const STATE_DOCUMENTS = { ...LIVE_DOCUMENTS, history } as const;
type Documents = typeof STATE_DOCUMENTS;

/** MDCX root type naming one state document kind */
export type DocumentKind = keyof Documents;

type Nodes<Kind extends DocumentKind> = Documents[Kind]["nodes"];

type Rule<
  Kind extends DocumentKind,
  Selector,
> = Selector extends keyof Nodes<Kind> ? Nodes<Kind>[Selector] : never;

type AttributeSchema<RuleType> = RuleType extends {
  readonly attributes: infer Schema extends z.ZodType;
}
  ? Schema
  : never;

/** entity block type a document kind may contain */
export type EntityKind<Kind extends DocumentKind> =
  Exclude<keyof Nodes<Kind>, `state:${Kind}`> extends infer Selector
    ? Selector extends `state:${infer Entity}`
      ? Entity
      : never
    : never;

type RootSchema<Kind extends DocumentKind> = AttributeSchema<
  Rule<Kind, `state:${Kind}`>
>;

type EntitySchema<
  Kind extends DocumentKind,
  Entity extends EntityKind<Kind>,
> = AttributeSchema<Rule<Kind, `state:${Entity}`>>;

/** validated front-matter attributes of one document kind */
export type DocumentAttributes<Kind extends DocumentKind> = z.infer<
  RootSchema<Kind>
>;

/** front-matter attributes a writer supplies, and a validated document holds */
export type DocumentAttributesInput<Kind extends DocumentKind> = z.input<
  RootSchema<Kind>
>;

/** validated attributes of one entity block */
export type EntityAttributes<
  Kind extends DocumentKind,
  Entity extends EntityKind<Kind>,
> = z.infer<EntitySchema<Kind, Entity>>;

/** attributes a writer supplies, and a validated document holds, for one entity block */
export type EntityAttributesInput<
  Kind extends DocumentKind,
  Entity extends EntityKind<Kind>,
> = z.input<EntitySchema<Kind, Entity>>;

/** a path or URL with optional change hints */
export type Locator = z.infer<typeof Locator>;
/** an observed result bound to its inputs */
export type Evidence = z.infer<typeof Evidence>;
/** where a migrated node came from */
export type Origin = z.infer<typeof Origin>;
/** one approval node, in the state its decision reached */
export type Approval = z.infer<typeof ApprovalAttributes>;
/** one actor who can approve, own a question, or give a direction */
export type Actor = z.infer<typeof ActorAttributes>;
/** a stream's completion receipt */
export type Completion = z.infer<typeof CompletionAttributes>;
/** the charter's specification anchors */
export type SpecificationProvenance = z.infer<typeof SpecificationProvenance>;
/** a work stream's pipeline position */
export type Phase = z.infer<typeof Phase>;
/** one task entity */
export type Task = z.infer<typeof TaskAttributes>;
/** one review finding */
export type Finding = z.infer<typeof FindingAttributes>;

/** the content-model schema contextual-markdown checks for one document kind */
export interface StateMdcxSchema<Kind extends DocumentKind> {
  readonly root: Documents[Kind]["root"];
  readonly unknown: "reject";
  readonly nodes: Nodes<Kind> & { readonly "common:*": typeof PROSE };
}

/**
 * the content model of one document kind for `Mdcx.validate()`: the root
 * carries the kind's front-matter schema and no ref, entity blocks sit directly
 * under the root with their ref pattern and attribute schema, prose fills
 * everything else, and any other node is rejected
 * @param kind document kind to validate
 * @returns a schema whose validation narrows the document to the kind
 */
export function stateMdcxSchema<Kind extends DocumentKind>(
  kind: Kind,
): StateMdcxSchema<Kind> {
  const definition: Documents[Kind] = STATE_DOCUMENTS[kind];

  return {
    root: definition.root,
    unknown: "reject",
    nodes: { ...definition.nodes, "common:*": PROSE },
  };
}
