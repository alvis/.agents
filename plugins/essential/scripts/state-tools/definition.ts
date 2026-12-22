/**
 * renders a tool's Zod contract as the short definition an agent loads. As JSON Schema the state tools take far more tokens, mostly to spell out nesting, and every session that touches state pays for them and then carries them. Here each top-level field keeps its name, type, and description, and whatever it nests is one line of notation in that description. No check is lost: the server still validates every call against the Zod contract, and its refusal names the field to fix
 * @module
 */

import { z } from "zod@4.6.7";

declare module "zod@4.6.7" {
  interface GlobalMeta {
    /** the notation to print in place of the derived one, for a shape an agent already knows, such as this tool's own fields */
    readonly notation?: string;
    /** the name a shape used in several places is printed under; its notation and description follow once, at the end */
    readonly term?: string;
  }
}

/** a JSON Schema node, with the metadata of {@link z.GlobalMeta} that Zod copies onto it */
type Node = z.core.JSONSchema.BaseSchema & { readonly notation?: string; readonly term?: string };

/** a published tool input */
export interface Definition {
  readonly type: "object";
  readonly properties: Readonly<Record<string, object>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

/** what one field's notation is written with */
interface Notes {
  /** the named shapes met so far, each with the line that defines it */
  readonly terms: Map<string, string>;
  /** nested fields left out */
  readonly unpublished: ReadonlySet<string>;
}

/** the notation of a value that takes any text, which a field leaves out */
const TEXT = "text";

/**
 * renders the definition of a tool
 * @param schema the tool's input contract
 * @param unpublished nested fields it accepts but no agent has to be told of
 * @returns its published input schema
 */
export function publish(schema: z.ZodType, unpublished: ReadonlySet<string> = new Set()): Definition {
  // inlined, a shape reused in several fields is described in each, where an agent reads it
  const root = z.toJSONSchema(schema, { io: "input", reused: "inline" }) as Node;

  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(root.properties ?? {}).map(([name, field]) => [name, property(field as Node, unpublished)])),
    ...(root.required?.length && { required: root.required }),
    additionalProperties: false,
  };
}

/**
 * renders one top-level field
 * @param node the field's schema
 * @param unpublished nested fields left out
 * @returns its type, its values when they are fixed, and its description with the notation of what it nests
 */
function property(node: Node, unpublished: ReadonlySet<string>): object {
  if (node.enum) return { enum: node.enum, ...(node.description && { description: node.description }) };

  const types = typesOf(node);
  const terms = new Map<string, string>();
  const shown = isNested(node) || node.examples ? notation(node, { terms, unpublished }) : undefined;
  const description = [[node.description, shown].filter(Boolean).join(": "), ...terms.values()].filter(Boolean).join("\n");

  return {
    ...typed(types),
    // some harnesses refuse an array that does not say what it holds
    ...(types.includes("array") && { items: typed(itemTypesOf(node)) }),
    ...(description && { description }),
  };
}

/**
 * writes JSON types as a JSON Schema does
 * @param types the types, repeated where alternatives share one
 * @returns the `type` keyword, or nothing when any value is accepted
 */
function typed(types: readonly string[]): { readonly type?: string | readonly string[] } {
  const distinct = [...new Set(types)];

  return distinct.length === 0 ? {} : { type: distinct.length === 1 ? distinct[0] : distinct };
}

/**
 * lists the shapes a node chooses between
 * @param node the schema
 * @returns the alternatives, or none for a single shape
 */
function alternativesOf(node: Node): readonly Node[] {
  return (node.anyOf ?? node.oneOf ?? []) as Node[];
}

/**
 * lists the JSON types a node accepts
 * @param node the schema
 * @returns the types, repeated where alternatives share one, and none when any value is accepted
 */
function typesOf(node: Node): string[] {
  return node.type === undefined ? alternativesOf(node).flatMap(typesOf) : [node.type].flat();
}

/**
 * lists the JSON types the items of a node's arrays accept
 * @param node the schema, an array or a choice that includes one
 * @returns the types, repeated where alternatives share one
 */
function itemTypesOf(node: Node): string[] {
  return [...alternativesOf(node).flatMap(itemTypesOf), ...(node.items ? typesOf(node.items as Node) : [])];
}

/**
 * tells whether a node's type leaves out something an agent has to know to fill it in
 * @param node the schema
 * @returns true when it holds an object, a fixed value, or its own notation
 */
function isNested(node: Node): boolean {
  if (node.notation !== undefined || node.properties !== undefined || node.enum !== undefined || node.const !== undefined) return true;

  return [...alternativesOf(node), node.items, node.additionalProperties].some((inner) => typeof inner === "object" && isNested(inner as Node));
}

/**
 * writes a shape as an agent would type it: a field that takes any text is its bare name, an optional one ends in `?`, and a value that has to look a certain way is shown by an example of each form
 * @param node the schema
 * @param notes the terms met so far and the fields left out
 * @returns the notation, or the shape's term
 */
function notation(node: Node, notes: Notes): string {
  const { term, description } = node;

  if (term === undefined) return shape(node, notes);

  if (!notes.terms.has(term)) {
    // held before it is written, so the lines keep the order an agent meets the terms in
    notes.terms.set(term, "");
    notes.terms.set(term, [`${term}: ${shape(node, notes)}`, description].filter(Boolean).join(". "));
  }

  return term;
}

/**
 * writes a shape without its term
 * @param node the schema
 * @param notes the terms met so far and the fields left out
 * @returns the notation
 */
function shape(node: Node, notes: Notes): string {
  if (node.notation !== undefined) return node.notation;

  if (node.const !== undefined) return JSON.stringify(node.const);

  if (node.enum) return JSON.stringify(node.enum.join("|"));

  if (node.examples && !isNested(node)) return node.examples.map((example) => JSON.stringify(example)).join(" | ");

  const alternatives = alternativesOf(node);

  if (alternatives.length > 0) {
    // shapes an agent chooses between by purpose say what each is for, one to a line
    const described = alternatives.some((item) => item.properties && item.term === undefined && item.description);
    const written = alternatives.map((item) => [notation(item, notes), described && item.description].filter(Boolean).join(" "));

    return [...new Set(written)].join(described ? "\n" : " | ");
  }

  if (node.type === "array") return `[${notation((node.items ?? {}) as Node, notes)}]`;

  if (node.properties) {
    const fields = Object.entries(node.properties).filter(([name]) => !notes.unpublished.has(name));

    return `{${fields.map(([name, field]) => entry(node.required?.includes(name) ? name : `${name}?`, notation(field as Node, notes))).join(", ")}}`;
  }

  return typesOf(node).map((type) => (type === "string" ? TEXT : type)).join(" | ") || TEXT;
}

/**
 * writes one field of an object
 * @param name the field, with its `?` when optional
 * @param value the notation of what it takes
 * @returns the bare name for any text, else the name with its value
 */
function entry(name: string, value: string): string {
  return value === TEXT ? name : `${name}:${value}`;
}
