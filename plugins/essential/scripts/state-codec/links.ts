import { posix } from "node:path";

import { z } from "zod@4.6.7";
import {
  ActorLink,
  ApprovalLink,
  CriterionLink,
  DirectionLink,
  DocumentLink,
  EvidenceLink,
  TaskLink,
} from "../state-model/scalars.ts";

import { attributeSchema } from "./document.ts";

import type { AnyDecodedDocument } from "./document.ts";

/** one link an attribute's schema types as a link */
export interface TypedLink {
  /** the link exactly as written */
  readonly link: string;
  /** entity type the linked node must have, such as `task`; absent when any node or document may be linked */
  readonly node?: string;
}

/** one link an attribute carries, to another document or to a node in its own */
export interface DocumentReference extends TypedLink {
  /** entity block carrying the link; absent when the front matter carries it */
  readonly ref?: string;
}

/** where a relative link points */
export interface ResolvedLink {
  /** state-root-relative target document */
  readonly target: string;
  /** entity ref inside the target, when the link names one */
  readonly targetRef?: string;
}

/** the registry of link scalars: the entity type each one's target must have, or `undefined` where any node or document may be linked */
const LINK_SCALARS: ReadonlyMap<z.core.$ZodType, string | undefined> = new Map<z.core.$ZodType, string | undefined>([
  [DocumentLink, undefined],
  [TaskLink, "task"],
  [CriterionLink, "criterion"],
  [ApprovalLink, "approval"],
  [ActorLink, "actor"],
  [EvidenceLink, "evidence"],
  [DirectionLink, "direction"],
]);

/**
 * finds the registered link scalar a schema derives from; `.describe()`, `.meta()`, `.refine()`, and other
 * checks clone a schema with its original as `_zod.parent`, so a derived link keeps its target type
 * @param schema schema to look up
 * @returns the registered scalar's target type, or nothing when the schema is no link
 */
function linkScalarOf(schema: z.core.$ZodType): { readonly node: string | undefined } | undefined {
  for (let current: z.core.$ZodType | undefined = schema; current; current = current._zod.parent)
    if (LINK_SCALARS.has(current)) return { node: LINK_SCALARS.get(current) };

  return undefined;
}

/** schema types that hold no nested value, so they can carry no link */
const LEAF_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "bigint",
  "symbol",
  "null",
  "undefined",
  "void",
  "never",
  "any",
  "unknown",
  "date",
  "enum",
  "literal",
  "nan",
  "template_literal",
  "file",
]);

/**
 * lists every cross-document link the kind's schema types as a link
 * @param document decoded document
 * @returns links in document order, front matter first
 */
export function documentReferences(
  document: AnyDecodedDocument,
): readonly DocumentReference[] {
  const root = linksOf(
    attributeSchema(document.kind, `state:${document.kind}`),
    document.attributes,
  );
  const entities = document.blocks.flatMap((block) =>
    "type" in block
      ? linksOf(
          attributeSchema(document.kind, `state:${block.type}`),
          block.attributes,
        ).map((link) => ({ ref: block.ref, ...link }))
      : [],
  );

  return [...root, ...entities];
}

/**
 * resolves a relative link against the linking document's directory
 * @param from state-root-relative path of the linking document
 * @param link relative `path.mdcx`, `path.mdcx#ref`, or `#ref` inside the linking document
 * @returns the target, or undefined when the link leaves the state root
 */
export function resolveLink(
  from: string,
  link: string,
): ResolvedLink | undefined {
  const [file = "", targetRef] = link.split("#", 2);
  const target = posix.normalize(
    file ? posix.join(posix.dirname(from), file) : from,
  );

  if (target === ".." || target.startsWith("../") || posix.isAbsolute(target))
    return undefined;

  return targetRef ? { target, targetRef } : { target };
}

/** a path whose directory is the state root, so a link resolved from it is relative to the root */
const STATE_ROOT_ANCHOR = "state.mdcx";

/**
 * resolves a locator's uri: against the citing document like a link, except that a uri starting at `works` names a path from the state root, as migrated evidence locators are written; a document under `archive/<id>/` reads `works/<id>/` as its own `archive/<id>/`, so archiving a stream keeps its receipts
 * @param from state-root-relative path of the citing document
 * @param uri the locator's uri as written
 * @returns the target, or undefined for a URL or a path leaving the state root
 */
export function locatorTarget(from: string, uri: string): ResolvedLink | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return undefined;

  const cited = /^works\/([^/]+)\//.exec(uri)?.[1];

  if (cited === undefined) return resolveLink(from, uri);

  return resolveLink(STATE_ROOT_ANCHOR, from.startsWith(`archive/${cited}/`) ? `archive/${uri.slice("works/".length)}` : uri);
}

/**
 * names the stream directory a path belongs to, live or archived
 * @param path state-root-relative path
 * @returns `works/<id>` or `archive/<id>`, otherwise undefined
 */
export function streamOf(path: string): string | undefined {
  return /^(?:works|archive)\/[^/]+(?=\/)/.exec(path)?.[0];
}

/**
 * walks a value alongside its schema and collects the values a link scalar types
 * @param schema schema the value satisfies
 * @param value validated value
 * @returns links in traversal order, each with the entity type its target must have
 * @throws {TypeError} on a schema type it cannot see inside, so a new field never drops out of graph safety silently
 */
export function linksOf(schema: z.core.$ZodType, value: unknown): TypedLink[] {
  const definition = schema._zod.def;
  const scalar = linkScalarOf(schema);

  if (scalar) {
    const { node } = scalar;

    return typeof value === "string" ? [node ? { link: value, node } : { link: value }] : [];
  }

  if (value === undefined || value === null || LEAF_TYPES.has(definition.type))
    return [];

  if ("innerType" in definition) {
    // optional, nullable, nonoptional, default, prefault, catch, and readonly wrap one schema
    return linksOf(definition.innerType as z.core.$ZodType, value);
  }

  if (schema instanceof z.ZodLazy) return linksOf(schema.unwrap(), value);

  const links = collectionLinksOf(schema, value) ?? combinedLinksOf(schema, value);

  if (links) return links;

  throw new TypeError(
    `link discovery cannot see inside a ${definition.type} schema; teach linksOf its shape`,
  );
}

/**
 * collects the links inside an array, tuple, object, or record value
 * @param schema schema the value satisfies
 * @param value validated value, neither undefined nor null
 * @returns links in traversal order, or undefined when the schema is no collection
 */
function collectionLinksOf(schema: z.core.$ZodType, value: unknown): TypedLink[] | undefined {
  if (schema instanceof z.ZodArray) {
    return Array.isArray(value)
      ? value.flatMap((item) => linksOf(schema.element, item))
      : [];
  }

  if (schema instanceof z.ZodTuple) {
    const { items, rest } = schema.def;

    return Array.isArray(value)
      ? value.flatMap((item, index) => {
          const element = items[index] ?? rest;

          return element ? linksOf(element, item) : [];
        })
      : [];
  }

  if (schema instanceof z.ZodObject) {
    return isRecord(value)
      ? Object.entries(schema.shape).flatMap(([key, field]) =>
          linksOf(field, value[key]),
        )
      : [];
  }

  if (schema instanceof z.ZodRecord) {
    return isRecord(value)
      ? Object.values(value).flatMap((item) =>
          linksOf(schema.valueType, item),
        )
      : [];
  }

  return undefined;
}

/**
 * collects the links of an intersection or union value
 * @param schema schema the value satisfies
 * @param value validated value, neither undefined nor null
 * @returns links in traversal order, or undefined when the schema combines no schemas
 */
function combinedLinksOf(schema: z.core.$ZodType, value: unknown): TypedLink[] | undefined {
  if (schema instanceof z.ZodIntersection) {
    const both = [
      ...linksOf(schema.def.left, value),
      ...linksOf(schema.def.right, value),
    ];

    // both sides see the same value, so a link both type is one link
    return both.filter(
      (candidate, index) =>
        both.findIndex(
          ({ link, node }) => link === candidate.link && node === candidate.node,
        ) === index,
    );
  }

  if (schema instanceof z.ZodUnion) {
    const option = schema.options.find(
      (candidate) => z.safeParse(candidate, value).success,
    );

    return option ? linksOf(option, value) : [];
  }

  return undefined;
}

/**
 * tells whether a value is a plain attribute mapping
 * @param value candidate
 * @returns true for a non-array object
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
