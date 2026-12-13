import { z } from "zod@4.6.7";

import {
  CapabilityId,
  FileReceiptHash,
  ReceiptHash,
  Revision,
  SCHEMA_ID,
  Sha256,
  Statement,
  Text,
  Timestamp,
  Uri,
  Url,
} from "./scalars.ts";

/**
 * a path or URL, which alone locates what was observed; `revision` is the
 * commit it was observed at, a change hint only, and `hash` a receipt hash
 * that only the tools write
 */
export const Locator = z.strictObject({
  uri: Uri,
  revision: Revision.optional(),
  hash: ReceiptHash.optional(),
});

/** a locator bound to a whole file, as an approval names the file it approves */
export const FileLocator = z.strictObject({
  uri: Uri,
  revision: Revision.optional(),
  hash: FileReceiptHash.optional(),
});

/** an observed result, where it is recorded, and the inputs it judged */
export const Evidence = z.strictObject({
  summary: Text,
  locator: Locator,
  inputs: z.array(Locator).nonempty(),
  observedAt: Timestamp.optional(),
  disposition: Text.optional(),
});

/** a later truth that makes completed history no longer current */
export const Validity = z.strictObject({
  state: z.enum(["stale", "unknown"]),
  reason: Statement,
});

/** who judged something and under which authority */
export const Reviewer = z.strictObject({
  identity: CapabilityId,
  authority: Statement,
});

/** a path bound to the exact content hash it had, as a migrated document names its legacy source */
export const HashLocator = z.strictObject({ uri: Uri, hash: Sha256 });

/** where a migrated node or document sat in its legacy file, and the legacy values the mapping changed */
const legacyTrace = {
  line: z.int().positive().optional(),
  legacyId: Text.optional(),
  legacyPosition: z.int().positive().optional(),
  original: z.record(z.string(), Text).optional(),
};

/**
 * where a migrated node came from; a node in a document whose root names a
 * source carries only its line and the rest, never its own source
 */
export const Origin = z
  .strictObject({
    source: Locator.optional(),
    migratedAt: Timestamp.optional(),
    ...legacyTrace,
  })
  .refine((origin) => Object.keys(origin).length > 0, {
    message: "an origin names where the node came from",
  });

/** the legacy file a migrated document came from, named once in its root */
export const RootOrigin = z.strictObject({
  source: Locator,
  migratedAt: Timestamp,
  ...legacyTrace,
});

/** front-matter fields shared by every live document's root attributes */
export const header = {
  schema: z.literal(SCHEMA_ID),
  origin: RootOrigin.optional(),
};

/** the optional origin every entity block may carry */
export const traced = { origin: Origin.optional() };

/**
 * the origin of a node in a history document: its root names the source once,
 * so the node carries the legacy line it came from and never a source of its own
 */
export const HistoryOrigin = z.strictObject({
  ...legacyTrace,
  line: z.int().positive(),
});

const VerifiedState = {
  verificationStatus: z.enum(["verified", "stale"]),
  verifiedAt: Timestamp,
};
const UnverifiedState = {
  verificationStatus: z.enum(["missing", "pending"]),
  verifiedAt: Timestamp.optional(),
};

/**
 * local readable copy and the hash-bound receipt that produced it; one is never
 * present without the other
 */
const Materialization = z.strictObject({
  copy: z.literal("spec/"),
  receipt: z.strictObject({
    uri: z
      .string()
      .regex(/^artifacts\/spec-sync\/materializations\/[A-Za-z0-9_.-]+\.json$/)
      .brand<"MaterializationReceipt">(),
    hash: FileReceiptHash,
    base: Text,
  }),
});

const external = {
  sourceKind: z.literal("external"),
  canonical: Url,
  acceptedBase: Text,
  materialization: Materialization.optional(),
};
const local = {
  sourceKind: z.enum(["repo", "inline"]),
  canonical: Text,
  acceptedBase: Text,
  materialization: Materialization.optional(),
};

/** the charter's exact specification anchors, one variant per source state */
export const SpecificationProvenance = z
  .union([
    z.strictObject({
      sourceKind: z.literal("none"),
      verificationStatus: z.literal("not-applicable"),
    }),
    z.strictObject({
      sourceKind: z.literal("pending"),
      verificationStatus: z.literal("pending"),
    }),
    z.strictObject({ ...external, ...VerifiedState }),
    z.strictObject({ ...external, ...UnverifiedState }),
    z.strictObject({ ...local, ...VerifiedState }),
    z.strictObject({ ...local, ...UnverifiedState }),
  ])
  .superRefine((provenance, context) => {
    if (
      "acceptedBase" in provenance &&
      provenance.materialization &&
      provenance.materialization.receipt.base !== provenance.acceptedBase
    ) {
      context.addIssue({
        code: "custom",
        path: ["materialization", "receipt", "base"],
        message: "the materialization receipt must record the accepted base",
      });
    }
  });
