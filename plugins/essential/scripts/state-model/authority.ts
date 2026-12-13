import { z } from "zod@4.6.7";

import { document, entity, preamble, root } from "./definition.ts";
import { FileLocator, header, Origin, traced } from "./provenance.ts";
import {
  ActorLink,
  CapabilityId,
  REF,
  Slug,
  Statement,
  Text,
  Timestamp,
} from "./scalars.ts";

// --- ACTORS --- //

/** someone who can approve, own an open question, or give a direction */
export const ActorAttributes = z.discriminatedUnion("party", [
  z.strictObject({
    ...traced,
    party: z.literal("human"),
    name: Text,
    authority: Statement,
  }),
  z.strictObject({
    ...traced,
    party: z.literal("agent"),
    capability: CapabilityId,
    role: Text,
  }),
  // a stand-in for a legacy record that named no one; only a node with an origin may link it
  z.strictObject({ ...traced, party: z.literal("unknown"), name: Text }),
]);

/** every actor of one state root, linked by approvals, directions, and open questions */
export const actors = document("state:actors", ["actors.mdcx"], {
  "state:actors": root(z.strictObject({ ...header, updated: Timestamp }), [
    "state:preamble",
    "state:actor",
  ]),
  "state:preamble": preamble,
  "state:actor": entity(REF.slug, ActorAttributes),
});

// --- APPROVALS --- //

/**
 * one request for approval of one file at one checksum, in the state its
 * decision reached; a newer node supersedes it, so nodes are never edited
 */
export const ApprovalAttributes = z.discriminatedUnion("state", [
  z.strictObject({
    ...traced,
    state: z.literal("requested"),
    subject: FileLocator,
    approver: ActorLink,
    requestedBy: ActorLink,
    requestedAt: Timestamp,
    scope: Statement,
  }),
  z.strictObject({
    ...traced,
    state: z.literal("approved"),
    subject: FileLocator,
    approver: ActorLink,
    decidedAt: Timestamp,
    scope: Statement,
    exceptions: z.array(Statement),
    receipt: FileLocator.optional(),
  }),
  z.strictObject({
    ...traced,
    state: z.literal("rejected"),
    subject: FileLocator,
    approver: ActorLink,
    decidedAt: Timestamp,
    reason: Statement,
  }),
  z.strictObject({
    ...traced,
    state: z.literal("withdrawn"),
    subject: FileLocator,
    by: ActorLink,
    at: Timestamp,
    reason: Statement,
  }),
  // a legacy file's approval words, naming the legacy file it approved
  z.strictObject({
    state: z.literal("legacy"),
    subject: FileLocator,
    approver: ActorLink,
    quote: Text,
    recordedAt: Timestamp.optional(),
    origin: Origin,
  }),
]);

/** every approval one stream asked for, oldest first */
export const approvals = document(
  "state:approvals",
  ["works/*/approvals.mdcx"],
  {
    "state:approvals": root(z.strictObject({ ...header, workId: Slug }), [
      "state:preamble",
      "state:approval",
    ]),
    "state:preamble": preamble,
    "state:approval": entity(REF.prefixed("approval"), ApprovalAttributes),
  },
);
