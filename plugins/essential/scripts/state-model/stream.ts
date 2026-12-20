import { z } from "zod@4.6.7";

import { document, entity, preamble, root } from "./definition.ts";
import {
  Evidence,
  header,
  Locator,
  Origin,
  SpecificationProvenance,
  traced,
  Validity,
} from "./provenance.ts";
import {
  ActorLink,
  ApprovalLink,
  CapabilityId,
  CriterionLink,
  DocumentLink,
  EvidenceLink,
  ParentTaskRef,
  Phase,
  REF,
  Revision,
  Slug,
  Statement,
  TaskLink,
  TaskRef,
  Text,
  Timestamp,
  Url,
} from "./scalars.ts";

// --- CHARTER --- //

/** a workspace anchor declared by the charter */
export const Anchor = z.strictObject({
  kind: z.enum([
    "git",
    "jj",
    "media-project",
    "asset-store",
    "requirements-authority",
  ]),
  locator: Text,
  revisionSemantics: Text,
});

/**
 * the charter, its success criteria, and provenance; whether it is approved
 * derives from the stream's `approvals.mdcx`, never from the charter
 */
export const charter = document("state:charter", ["works/*/goal.mdcx"], {
  "state:charter": root(
    // one object with a refinement rather than a union, so a refused attribute is still named by its own path
    z
      .strictObject({
        ...header,
        workId: Slug,
        revision: z.int().positive(),
        created: Timestamp,
        specification: SpecificationProvenance,
        anchors: z.array(Anchor).nonempty().optional(),
        /** Work IDs of the lane streams a coordinator splits its work across, each declaring its own workspace */
        lanes: z.array(Slug).nonempty().optional(),
        /** a later reader wrote the criteria from what the work had already done */
        reconstructed: z.literal(true).optional(),
      })
      .refine((charter) => charter.anchors !== undefined || charter.lanes !== undefined, {
        path: ["anchors"],
        message: "a charter declares its workspace anchors unless it names the lanes that own them",
      }),
    ["state:preamble", "state:criterion", "state:scope"],
  ),
  "state:preamble": preamble,
  "state:criterion": entity(
    REF.criterion,
    z.strictObject({ ...traced, expectedEvidence: Text }),
  ),
  "state:scope": entity(
    REF.prefixed("scope"),
    z.strictObject({ ...traced, disposition: z.enum(["in", "out"]) }),
  ),
});

// --- TASK REGISTRY --- //

const Settings = z.strictObject({ model: Text, effort: Text });

/** delivery role, agent, settings, plan checkpoint, and declared review */
export const Owner = z.strictObject({
  role: Text,
  agent: Text.optional(),
  planned: Settings.optional(),
  observed: Settings.optional(),
  checkpoint: Text.optional(),
  review: z.array(Text).optional(),
});

const taskBase = {
  ...traced,
  summary: Text,
  targets: z.array(Text),
  dependsOn: z.array(TaskRef),
  required: z.boolean(),
  acceptance: z.array(CriterionLink),
  owner: Owner,
  evidence: z.array(EvidenceLink).optional(),
  validity: Validity.optional(),
};

/** one task entity; each status carries exactly the evidence its transition needs */
export const TaskAttributes = z.discriminatedUnion("status", [
  z.strictObject({ ...taskBase, status: z.enum(["planned", "working"]) }),
  z.strictObject({
    ...taskBase,
    status: z.literal("done"),
    evidence: z.array(EvidenceLink).nonempty(),
  }),
  z.strictObject({
    ...taskBase,
    status: z.literal("failed"),
    attempt: z.strictObject({ outcome: z.literal("fail"), at: Timestamp }),
    recovery: z.strictObject({
      kind: z.enum(["retry", "disposition"]),
      detail: Statement,
    }),
  }),
  z.strictObject({
    ...taskBase,
    status: z.literal("blocked"),
    unblock: Statement,
  }),
  z.strictObject({
    ...taskBase,
    status: z.literal("superseded"),
    required: z.literal(false),
    reason: Statement,
    replacedBy: z.array(TaskRef).nonempty(),
  }),
  z.strictObject({
    ...taskBase,
    status: z.literal("cancelled"),
    required: z.literal(false),
  }),
]);

/** one proof, linked by every task, event, and completion that relies on it */
export const EvidenceAttributes = z.strictObject({
  ...traced,
  ...Evidence.shape,
  validity: Validity.optional(),
});

/** the evidence entity every document that holds evidence declares, one rule so a ref means one shape */
const evidenceNode = entity(REF.prefixed("ev"), EvidenceAttributes);

const pullRequestBase = {
  number: z.int().positive(),
  url: Url,
  repository: Text,
  head: Text,
};

const PullRequest = z.discriminatedUnion("status", [
  z.strictObject({
    ...pullRequestBase,
    status: z.enum(["draft", "open", "closed"]),
  }),
  z.strictObject({
    ...pullRequestBase,
    status: z.literal("merged"),
    mergedRevision: Revision,
  }),
]);

const Promotion = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("paths"),
    paths: z.array(Locator).nonempty(),
  }),
  z.strictObject({ mode: z.literal("not-required"), evidence: EvidenceLink }),
]);

/**
 * the completion receipt: a recorded completion, or a legacy file's completion
 * words, which only a migrated node with an origin may carry
 */
export const CompletionAttributes = z.union([
  z.strictObject({
    ...traced,
    completedAt: Timestamp,
    landing: z.array(EvidenceLink).nonempty(),
    promotion: Promotion,
    outlives: z.array(
      z.strictObject({ summary: Text, owner: Statement, carrier: Locator }),
    ),
    decisionDispositions: z.array(
      z.strictObject({
        decision: DocumentLink,
        kind: z.enum([
          "adr",
          "product-record",
          "production-record",
          "work-receipt",
          "expired-archive",
        ]),
        carrier: Locator,
      }),
    ),
  }),
  z.strictObject({ state: z.literal("legacy"), quote: Text, origin: Origin }),
]);

/**
 * the parking receipt of a stream that left live work unfinished: when, why,
 * the phase unparking restores, and the approval that authorized it; a landed
 * or already retired stream never parks, so `from` names a live phase
 */
export const ParkingAttributes = z.strictObject({
  ...traced,
  parkedAt: Timestamp,
  reason: Statement,
  from: Phase.exclude(["completed", "archived", "parked"]),
  approval: ApprovalLink,
});

const streamBase = {
  ...header,
  workId: Slug,
  stateRevision: z.int().positive(),
  updated: Timestamp,
};

/** the root task registry and its child mirrors */
export const stream = document(
  "state:stream",
  ["works/*/state.mdcx", "works/*/state/*.mdcx"],
  {
    "state:stream": root(
      z.discriminatedUnion("role", [
        z.strictObject({
          ...streamBase,
          role: z.literal("root"),
          phase: Phase,
          blockedOn: Statement.optional(),
          planRevision: z.int().positive(),
          writtenUnder: Revision,
          repositoryRevision: Revision.optional(),
          syncState: Text,
          reviewState: Text,
          currentTask: TaskRef.optional(),
          nextOwner: Text.optional(),
          nextAction: Text.optional(),
          /** capability-level work type takeover routes by, never a skill name */
          continuationIntent: Text.optional(),
          pendingProposals: z.array(DocumentLink).optional(),
        }),
        z.strictObject({
          ...streamBase,
          role: z.literal("child"),
          parentTask: ParentTaskRef,
        }),
      ]),
      [
        "state:preamble",
        "state:evidence",
        "state:task",
        "state:note",
        "state:submission",
        "state:completion",
        "state:parking",
      ],
    ),
    "state:preamble": preamble,
    "state:evidence": evidenceNode,
    "state:task": entity(REF.task, TaskAttributes),
    "state:note": entity(
      REF.prefixed("note"),
      z.strictObject({
        ...traced,
        topic: z.enum([
          "decision",
          "dependency",
          "blocker",
          "risk",
          "evidence",
        ]),
        at: Timestamp.optional(),
        by: CapabilityId.optional(),
      }),
    ),
    "state:submission": entity(
      REF.singleton("submission"),
      z.discriminatedUnion("delivery", [
        z.strictObject({
          ...traced,
          delivery: z.literal("coding"),
          pullRequests: z.array(PullRequest).nonempty(),
        }),
        z.strictObject({
          ...traced,
          delivery: z.literal("non-coding"),
          deliverables: z
            .array(
              z.strictObject({
                title: Text,
                locator: Locator,
                reviewed: z.boolean(),
              }),
            )
            .nonempty(),
          accepter: Statement,
        }),
      ]),
    ),
    "state:completion": entity(
      REF.singleton("completion"),
      CompletionAttributes,
    ),
    "state:parking": entity(REF.singleton("parking"), ParkingAttributes),
  },
);

// --- PLAN AND FOCUS --- //

/** the remainder; whether it is approved derives from the stream's `approvals.mdcx` */
export const plan = document("state:plan", ["works/*/plan.mdcx"], {
  "state:plan": root(z.strictObject({ ...header, workId: Slug }), [
    "state:preamble",
  ]),
  "state:preamble": preamble,
});

/** narrow current focus and handback point */
export const working = document(
  "state:working",
  ["works/*/state/working.mdcx"],
  {
    "state:working": root(
      z.strictObject({
        ...header,
        workId: Slug,
        focus: Text,
        handback: Text,
        nextAction: Text.optional(),
        tasks: z.array(TaskLink).optional(),
        fastPaths: z.array(Text).optional(),
      }),
      [],
    ),
  },
);

/** optional, non-authoritative task detail */
export const planDetail = document(
  "state:plan-detail",
  ["works/*/state/plan.mdcx"],
  {
    "state:plan-detail": root(z.strictObject({ ...header, workId: Slug }), [
      "state:task-detail",
    ]),
    "state:task-detail": entity(REF.task, z.strictObject(traced)),
  },
);

/** resumable findings and evidence pointers */
export const discovery = document(
  "state:discovery",
  ["works/*/state/discovery.mdcx"],
  {
    "state:discovery": root(z.strictObject({ ...header, workId: Slug }), [
      "state:observation",
    ]),
    "state:observation": entity(
      REF.prefixed("obs"),
      z.strictObject({
        ...traced,
        observedAt: Timestamp,
        evidence: z.array(Evidence).optional(),
      }),
    ),
  },
);

// --- HISTORY --- //

/** append-only state transitions and their numbered segments */
export const journal = document(
  "state:journal",
  ["works/*/state/journal.mdcx", "works/*/state/*-journal.mdcx"],
  {
    "state:journal": root(
      z.strictObject({
        ...header,
        workId: Slug,
        segments: z.array(DocumentLink).optional(),
      }),
      ["state:event"],
    ),
    "state:event": entity(
      REF.event,
      z.strictObject({
        ...traced,
        at: Timestamp,
        actor: Text,
        capability: CapabilityId,
        eventType: z.enum([
          "status",
          "decision",
          "revision",
          "sync",
          "sweep",
          "review",
          "lease",
        ]),
        subject: Text,
        summary: Text,
        evidence: z.array(EvidenceLink).optional(),
        invalidates: z.array(Text).optional(),
        decision: DocumentLink.optional(),
      }),
    ),
  },
);

/**
 * evidence kept outside the task registry, so the registry grows only by task entries: an index and numbered segments that roll at the size limit the way the journal's do; evidence already in `state.mdcx` stays there. The root is `state:evidence-log` because `state:evidence` names the entity.
 */
export const evidenceLog = document(
  "state:evidence-log",
  ["works/*/state/evidence.mdcx", "works/*/state/*-evidence.mdcx"],
  {
    "state:evidence-log": root(
      z.strictObject({
        ...header,
        workId: Slug,
        segments: z.array(DocumentLink).optional(),
      }),
      ["state:evidence"],
    ),
    "state:evidence": evidenceNode,
  },
);

/** approved plan and charter revisions, each linking the approval that granted it */
export const revisions = document(
  "state:revisions",
  ["works/*/state/revisions.mdcx"],
  {
    "state:revisions": root(z.strictObject({ ...header, workId: Slug }), [
      "state:revision",
    ]),
    "state:revision": entity(
      REF.revision,
      z.strictObject({
        ...traced,
        at: Timestamp,
        what: Text,
        why: Text,
        approval: ApprovalLink,
        specificationBase: Text.optional(),
      }),
    ),
  },
);

const question = {
  ...traced,
  text: Text,
  owner: ActorLink,
  waitingSince: Timestamp,
  awaitingUser: z.boolean(),
};

/** open questions and their answers */
export const unresolved = document(
  "state:unresolved",
  ["works/*/state/unresolved.mdcx"],
  {
    "state:unresolved": root(z.strictObject({ ...header, workId: Slug }), [
      "state:question",
    ]),
    "state:question": entity(
      REF.question,
      z.union([
        z.strictObject(question),
        z.strictObject({ ...question, resolvedAt: Timestamp, answer: Text }),
      ]),
    ),
  },
);
