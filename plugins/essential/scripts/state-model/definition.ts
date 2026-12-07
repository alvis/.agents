import { z } from "zod@4.6.7";

import { traced } from "./provenance.ts";
import { REF } from "./scalars.ts";

/** MDCX selector of a state root or entity block */
export type StateSelector = `state:${string}`;

/** state-root-relative location pattern of one document kind */
export type StatePath = `${string}.mdcx`;

/** attribute schema for a node whose meaning lives entirely in its body */
export const NoAttributes = z.strictObject({});

/** children of an entity block or prose node: plain prose only */
const PROSE_CHILDREN = [{ node: "common:*" }] as const;

/** prose may contain only plain, unannotated Markdown */
export const PROSE = {
  ref: false,
  attributes: NoAttributes,
  children: PROSE_CHILDREN,
} as const;

/**
 * the rule of one document root; MDCX reserves the top-level attribute keys
 * `kind`, `type`, and `ref`, and the path is the root's identity, so it has no ref
 * @param attributes Standard Schema validator for the front-matter attributes
 * @param entities entity block selectors that may sit directly under the root
 * @returns the root's node rule
 */
export const root = <
  Attributes extends z.ZodType,
  const Entities extends readonly StateSelector[],
>(
  attributes: Attributes,
  entities: Entities,
) =>
  ({
    ref: false,
    attributes,
    children: [{ node: ["common:*", ...entities] }],
  }) as const;

/**
 * the rule of one entity block kind; refs are document-local and the body is prose
 * @param ref pattern every ref of this entity matches
 * @param attributes Standard Schema validator for the block's attribute mapping
 * @returns the entity's node rule
 */
export const entity = <Attributes extends z.ZodType>(
  ref: RegExp,
  attributes: Attributes,
) => ({ ref, attributes, children: PROSE_CHILDREN }) as const;

/** authored prose section such as a goal or summary, kept apart from every other ref family */
export const preamble = entity(
  REF.prefixed("preamble"),
  z.strictObject(traced),
);

type RootRule = ReturnType<typeof root>;
type EntityRule = ReturnType<typeof entity>;
type ChildSelectors<Rule> = Rule extends {
  readonly children: readonly [{ readonly node: readonly (infer Child)[] }];
}
  ? Exclude<Child, "common:*">
  : never;

/** the compile-time verdict that a root lists exactly the entity blocks its document declares */
type Listed<Nodes, Root extends keyof Nodes> = [
  ChildSelectors<Nodes[Root]>,
] extends [Exclude<keyof Nodes, Root>]
  ? [Exclude<keyof Nodes, Root>] extends [ChildSelectors<Nodes[Root]>]
    ? unknown
    : { "root children omit a declared entity": Exclude<keyof Nodes, Root> }
  : { "root children name an undeclared entity": ChildSelectors<Nodes[Root]> };

/**
 * one state document kind as the MDCX content model contextual-markdown checks
 * @param rootSelector `state:<kind>` selector of the document root
 * @param paths state-root-relative locations of the kind, where `*` matches one or more characters inside a single path segment and a `**` segment matches zero or more whole segments
 * @param nodes the root rule under `rootSelector` plus every entity rule, keyed by selector
 * @returns the document's root selector, locations, and node rules
 */
export const document = <
  const Root extends StateSelector,
  const Nodes extends { readonly [Selector in Root]: RootRule } & {
    readonly [Selector: StateSelector]: RootRule | EntityRule;
  },
>(
  rootSelector: Root,
  paths: readonly StatePath[],
  nodes: Nodes & Listed<Nodes, NoInfer<Root>>,
) => ({ root: rootSelector, paths, nodes });
