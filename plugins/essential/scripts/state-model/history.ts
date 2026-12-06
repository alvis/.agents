import { z } from "zod@4.6.7";

import { entity } from "./definition.ts";
import { HashLocator, HistoryOrigin } from "./provenance.ts";
import {
  ActorLink,
  CalendarDate,
  DirectionLink,
  REF,
  SCHEMA_ID,
  Slug,
  Text,
  Timestamp,
  Url,
} from "./scalars.ts";

import type { StateSelector } from "./definition.ts";

/** how much of a legacy time the record actually stated */
const Precision = z.enum(["day", "hour", "minute"]);

/** a legacy time: a full instant, or only the calendar day the record named */
const LegacyTime = z.union([Timestamp, CalendarDate]);

/** why legacy text stayed raw instead of becoming a typed node */
const RawReason = z.enum([
  "off-grammar",
  "recomputed-field",
  "unmapped-field",
  "unmapped-section",
]);

/** front matter of a history document: the legacy file it preserves, named once */
const HistoryHeader = z.strictObject({
  schema: z.literal(SCHEMA_ID),
  workId: Slug.optional(),
  source: HashLocator,
  migratedAt: Timestamp,
});

/** the node types only a history document holds, in their own form */
const HISTORY_ONLY = {
  "state:pr-check": entity(
    REF.prefixed("check"),
    z.strictObject({
      origin: HistoryOrigin,
      pullRequest: z.int().positive(),
      check: Text,
      conclusion: Text,
      url: Url,
      observedAt: Timestamp,
    }),
  ),
  "state:sync-run": entity(
    REF.prefixed("sync"),
    z.strictObject({
      origin: HistoryOrigin,
      system: Text,
      item: Text,
      from: Text,
      to: Text,
      outcome: Text,
      at: Timestamp,
      reason: Text.optional(),
    }),
  ),
  "state:direction": entity(
    REF.prefixed("direction"),
    z.strictObject({
      origin: HistoryOrigin,
      topic: Text,
      by: ActorLink,
      at: LegacyTime,
      atPrecision: Precision.optional(),
      supersedes: z.array(DirectionLink).optional(),
    }),
  ),
} as const;

/** the attribute rule of one node type, as the unverified form relaxes it */
interface NodeRule {
  readonly ref: RegExp | false;
  readonly attributes: z.ZodType;
}

/** keys the unverified form owns, so no type's own property may claim them */
const FORM_KEYS = new Set(["schema", "origin", "verification", "unmet"]);

/**
 * relaxes one object variant: every property listed in `unmet` may be absent
 * or plain text, and every other property keeps its own schema; object-level
 * refinements are dropped because they relate properties the form may leave unmet
 * @param variant strict object variant of a node type
 * @returns the variant's unverified form
 */
function relaxObject(variant: z.ZodObject): z.ZodType {
  const shape: Readonly<Record<string, z.ZodType>> = Object.fromEntries(
    Object.entries(variant.shape).filter(([key]) => !FORM_KEYS.has(key)),
  );
  const keys = Object.keys(shape);

  return z
    .strictObject({
      ...Object.fromEntries(
        keys.map((key) => [key, z.union([shape[key]!, Text]).optional()]),
      ),
      verification: z.literal("unverified"),
      unmet: z.array(z.enum(keys as [string, ...string[]])).nonempty(),
      origin: HistoryOrigin,
    })
    .superRefine((value, context) => {
      const unmet = new Set<string>(value.unmet);
      const properties: Readonly<Record<string, unknown>> = value;

      for (const key of keys.filter((name) => !unmet.has(name))) {
        const checked = z.safeParse(shape[key]!, properties[key]);

        for (const issue of checked.error?.issues ?? []) {
          context.addIssue({
            code: "custom",
            path: [key, ...issue.path],
            message: issue.message,
          });
        }
      }
    });
}

/**
 * one object variant in its normal form inside a history document: the type's
 * own properties and refinements, with the history origin required in place of
 * the live origin and no schema stamp, which the history root carries
 * @param variant strict object variant of a node type
 * @returns the variant's history form
 */
function inHistoryObject(variant: z.ZodObject): z.ZodType {
  const shape: Readonly<Record<string, z.ZodType>> = Object.fromEntries(
    Object.entries(variant.shape).filter(([key]) => !FORM_KEYS.has(key)),
  );
  const normal = z.strictObject({ ...shape, origin: HistoryOrigin });
  // the variant's refinements read the same properties, which the history form keeps
  const checks = (variant._zod.def.checks ?? []) as z.core.$ZodCheck<
    z.output<typeof normal>
  >[];

  return checks.length > 0 ? normal.check(...checks) : normal;
}

/**
 * a node type's attribute schema in its normal form inside a history document
 * @param schema an object or a union of object variants
 * @returns the history form, one variant per object variant
 * @throws {TypeError} on a schema shape the form does not know, so a new node type cannot silently skip history
 */
function inHistory(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodObject) return inHistoryObject(schema);

  if (schema instanceof z.ZodUnion) {
    const variants = (schema.options as readonly z.ZodType[]).map(inHistory);

    return z.union(variants as [z.ZodType, z.ZodType, ...z.ZodType[]]);
  }

  throw new TypeError(
    `a history document cannot hold a ${schema._zod.def.type} schema`,
  );
}

/**
 * relaxes a node type's attribute schema into its unverified form
 * @param schema an object or a union of object variants
 * @returns the unverified form, one relaxed variant per object variant
 * @throws {TypeError} on a schema shape the form does not know, so a new node type cannot silently skip history
 */
function relax(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodObject) return relaxObject(schema);

  if (schema instanceof z.ZodUnion) {
    const variants = (schema.options as readonly z.ZodType[]).map(relax);

    return z.union(variants as [z.ZodType, z.ZodType, ...z.ZodType[]]);
  }

  throw new TypeError(
    `the unverified form cannot relax a ${schema._zod.def.type} schema`,
  );
}

/**
 * the ref an entity takes in the unverified form: its own ref family, or
 * `<type>-<slug>` where the legacy text cannot supply that family's identity
 * @param selector `state:<type>` selector
 * @param own the type's own ref pattern; false for a document root
 * @returns the pattern
 */
function unverifiedRef(selector: StateSelector, own: RegExp | false): RegExp {
  const fallback = REF.prefixed(selector.slice("state:".length));

  return own ? new RegExp(`${own.source}|${fallback.source}`) : fallback;
}

/** a node type inside a history document: its normal form, or its unverified form where it has properties to leave unmet */
interface HistoryRule {
  readonly ref: RegExp;
  readonly attributes: z.ZodType;
  readonly children: readonly [{ readonly node: "common:*" }];
}

/**
 * one node type's rule inside a history document
 * @param selector `state:<type>` selector
 * @param rule the type's own rule
 * @returns the normal form and, unless the type is a preamble with no properties to leave unmet, the unverified form
 */
function historyRule(selector: StateSelector, rule: NodeRule): HistoryRule {
  const normal = selector === "state:preamble" ? inHistory(rule.attributes) : undefined;

  return {
    ref: unverifiedRef(selector, rule.ref),
    attributes:
      normal ??
      z.union([
        selector in HISTORY_ONLY ? rule.attributes : inHistory(rule.attributes),
        relax(rule.attributes),
      ]),
    children: [{ node: "common:*" }],
  };
}

/**
 * the raw node: legacy text no node type fits, kept verbatim as its body
 * @param intended node type names a raw node may say it was meant to become
 * @returns the raw node's rule
 */
const rawNode = (intended: readonly [string, ...string[]]) =>
  entity(
    REF.prefixed("raw"),
    z.strictObject({
      origin: HistoryOrigin,
      reason: RawReason,
      intended: z.enum(intended).optional(),
      at: LegacyTime.optional(),
      atPrecision: Precision.optional(),
      actor: Text.optional(),
      fields: z.record(z.string(), Text).optional(),
    }),
  );

/** the node rules of the history document kind over a set of live node types */
export type HistoryNodes<Live> = {
  readonly "state:history": {
    readonly ref: false;
    readonly attributes: typeof HistoryHeader;
    readonly children: readonly [
      { readonly node: readonly ("common:*" | StateSelector)[] },
    ];
  };
} & {
  readonly [Selector in keyof Live | keyof typeof HISTORY_ONLY]: HistoryRule;
} & {
  readonly "state:raw": ReturnType<typeof rawNode>;
};

/**
 * the history document kind: legacy content with no live home, as any live or
 * history-only node type in its normal form or its unverified form, or as raw
 * nodes; every node carries the legacy line it came from
 * @param live every live node rule keyed by selector, roots included
 * @returns the history document's node rules
 */
export function historyNodes<
  const Live extends Readonly<Record<StateSelector, NodeRule>>,
>(live: Live): HistoryNodes<Live> {
  const typed = Object.fromEntries(
    Object.entries<NodeRule>({ ...live, ...HISTORY_ONLY }).map(
      ([selector, rule]) => [
        selector,
        historyRule(selector as StateSelector, rule),
      ],
    ),
  );
  const intended = Object.keys(typed).map((selector) =>
    selector.slice("state:".length),
  ) as [string, ...string[]];
  const entities = { ...typed, "state:raw": rawNode(intended) };

  return {
    "state:history": {
      ref: false,
      attributes: HistoryHeader,
      children: [{ node: ["common:*", ...Object.keys(entities)] }],
    },
    ...entities,
  } as HistoryNodes<Live>;
}

/** state-root locations of history documents */
export const HISTORY_PATHS = [
  "works/*/legacy/**/*.mdcx",
  "archive/*/legacy/**/*.mdcx",
  "legacy/**/*.mdcx",
] as const;
