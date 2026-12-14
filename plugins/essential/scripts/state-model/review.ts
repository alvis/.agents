import { z } from "zod@4.6.7";

import { document, entity, root } from "./definition.ts";
import {
  Evidence,
  header,
  Reviewer,
  traced,
  Validity,
} from "./provenance.ts";
import {
  ApprovalLink,
  DocumentLink,
  REF,
  ReviewAreaName,
  Severity,
  Sha256,
  Statement,
  TaskLink,
  Text,
  Timestamp,
} from "./scalars.ts";

const findingBase = {
  ...traced,
  severity: Severity,
  summary: Text,
  evidence: z.array(Evidence).optional(),
  // a reopened or fixed finding keeps the disposition it had as history; only acknowledged and skipped require it
  rationale: Statement.optional(),
  owner: Statement.optional(),
  recheck: Statement.optional(),
  riskAcceptance: ApprovalLink.optional(),
};

const riskDisposition = {
  ...findingBase,
  status: z.enum(["acknowledged", "skipped"]),
  rationale: Statement,
  owner: Statement,
  recheck: Statement,
};

/**
 * one review finding; closed non-fixed dispositions carry rationale, owner,
 * and recheck, and P0/P1 additionally carry a bound risk acceptance
 */
export const FindingAttributes = z.union([
  z.strictObject({ ...findingBase, status: z.enum(["open", "deferred"]) }),
  z.strictObject({
    ...findingBase,
    status: z.literal("fixed"),
    evidence: z.array(Evidence).nonempty(),
  }),
  z.strictObject({
    ...riskDisposition,
    severity: Severity.extract(["P2", "P3"]),
  }),
  z.strictObject({
    ...riskDisposition,
    severity: Severity.extract(["P0", "P1"]),
    riskAcceptance: ApprovalLink,
  }),
]);

const count = z.int().nonnegative();

/**
 * one area's five disposition counts and the two derived counts:
 * `fixed`, `acknowledged`, and `skipped` are closed; `open` and `deferred` are outstanding
 */
const AreaSummary = z
  .strictObject({
    ...traced,
    path: DocumentLink,
    open: count,
    fixed: count,
    acknowledged: count,
    deferred: count,
    skipped: count,
    closed: count,
    outstanding: count,
  })
  .superRefine((summary, context) => {
    if (
      summary.closed !==
      summary.fixed + summary.acknowledged + summary.skipped
    ) {
      context.addIssue({
        code: "custom",
        path: ["closed"],
        message: "closed must equal fixed + acknowledged + skipped",
      });
    }
    if (summary.outstanding !== summary.open + summary.deferred) {
      context.addIssue({
        code: "custom",
        path: ["outstanding"],
        message: "outstanding must equal open + deferred",
      });
    }
  });

/** roll-up of every review area's disposition counts */
export const review = document("state:review", ["works/*/review.mdcx"], {
  "state:review": root(z.strictObject({ ...header, updated: Timestamp }), [
    "state:area-summary",
  ]),
  "state:area-summary": entity(REF.reviewArea, AreaSummary),
});

/** one area's scope binding and findings */
export const reviewArea = document(
  "state:review-area",
  ["works/*/reviews/*.mdcx"],
  {
    "state:review-area": root(
      z.strictObject({
        ...header,
        area: ReviewAreaName,
        reviewedAt: Timestamp,
        reviewedRevision: z.int().positive(),
        reviewedTasks: z.array(TaskLink).nonempty(),
        taskDefinitionHash: Sha256,
        reviewer: Reviewer,
        approval: ApprovalLink.optional(),
        validity: Validity.optional(),
      }),
      ["state:finding"],
    ),
    "state:finding": entity(REF.prefixed("finding"), FindingAttributes),
  },
);
