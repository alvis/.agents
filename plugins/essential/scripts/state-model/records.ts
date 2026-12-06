import { z } from "zod@4.6.7";

import { document, entity, root } from "./definition.ts";
import { header, Locator, traced } from "./provenance.ts";
import {
  ApprovalLink,
  CalendarDate,
  DocumentLink,
  REF,
  Statement,
  Text,
  Timestamp,
} from "./scalars.ts";

/** canonical child status of each work-local record kind */
export const RecordStatus = {
  proposal: z.enum(["open", "accepted", "rejected", "withdrawn"]),
  change: z.enum(["pending", "applied", "reverted", "superseded"]),
  decision: z.enum(["proposed", "accepted", "rejected", "superseded"]),
  design: z.enum([
    "draft",
    "approved",
    "implemented",
    "promoted",
    "superseded",
  ]),
} as const;

const recordBase = {
  ...header,
  headline: Text,
  owner: Statement,
  created: Timestamp,
  provenance: z.array(Text).nonempty(),
  approvals: z.array(ApprovalLink).optional(),
};

/** a departure from the canonical specification, bound to the base it departs from */
const deviation = entity(
  REF.prefixed("deviation"),
  z.strictObject({ ...traced, against: Locator }),
);

/** a proposed, not yet implemented choice */
export const proposal = document(
  "state:proposal",
  ["works/*/proposals/*.mdcx"],
  {
    "state:proposal": root(
      z.strictObject({ ...recordBase, status: RecordStatus.proposal }),
      ["state:deviation"],
    ),
    "state:deviation": deviation,
  },
);

/** an implemented change or explainer */
export const change = document("state:change", ["works/*/changes/*.mdcx"], {
  "state:change": root(
    z.strictObject({
      ...recordBase,
      status: RecordStatus.change,
      proposal: DocumentLink.optional(),
    }),
    ["state:deviation"],
  ),
  "state:deviation": deviation,
});

const causal = {
  supersedes: z.array(Text).optional(),
  affects: z.array(Text).optional(),
  invalidates: z.array(Text).optional(),
  preserves: z.array(Text).optional(),
  effectiveFrom: CalendarDate.optional(),
};

/** one decision and its causal links */
export const decision = document(
  "state:decision",
  ["works/*/decisions/*.mdcx"],
  {
    "state:decision": root(
      z.discriminatedUnion("status", [
        z.strictObject({
          ...recordBase,
          ...causal,
          status: RecordStatus.decision.exclude(["superseded"]),
        }),
        z.strictObject({
          ...recordBase,
          ...causal,
          status: z.literal("superseded"),
          supersededBy: DocumentLink,
        }),
      ]),
      [],
    ),
  },
);

/** one design candidate or reasoning unit */
export const design = document("state:design", ["works/*/design/*.mdcx"], {
  "state:design": root(
    z.strictObject({ ...recordBase, status: RecordStatus.design }),
    [],
  ),
});

/** lazy record indexes whose rows link to children; status and headline derive from them */
export const recordIndex = document(
  "state:record-index",
  [
    "works/*/proposals.mdcx",
    "works/*/changes.mdcx",
    "works/*/decisions.mdcx",
    "works/*/design.mdcx",
  ],
  {
    "state:record-index": root(
      z.strictObject({
        ...header,
        records: z.enum(["proposals", "changes", "decisions", "design"]),
        lastReconciled: Timestamp,
      }),
      ["state:record-row"],
    ),
    "state:record-row": entity(
      REF.slug,
      z.strictObject({ ...traced, path: DocumentLink }),
    ),
  },
);
