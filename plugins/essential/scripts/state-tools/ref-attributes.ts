/**
 * which attributes of a state document can name another node by its ref. The
 * state model types a stable reference (a journal `subject`, `invalidates`, a
 * task's `dependsOn`) as text, so the only fact it holds is that the value is
 * a plain string: every string-valued attribute of the kind is a candidate,
 * and a candidate counts as a citation only when its value is exactly a ref.
 */

import { kindForPath } from "../state-codec/document.ts";
import { STATE_DOCUMENTS } from "../state-model.ts";

import type { DocumentKind } from "../state-model.ts";

/** the part of a zod schema this walk reads; zod 4 keeps it under `_zod.def` */
interface Def {
  readonly type: string;
  readonly format?: string;
  readonly shape?: Readonly<Record<string, Schema>>;
  readonly options?: readonly Schema[];
  readonly innerType?: Schema;
  readonly element?: Schema;
  readonly in?: Schema;
  readonly left?: Schema;
  readonly right?: Schema;
}

/** a zod schema as far as this walk reads it */
interface Schema {
  readonly _zod: { readonly def: Def };
}

/** names of the string-valued attributes per document kind, worked out once */
const cache = new Map<DocumentKind, readonly string[]>();

/**
 * lists the attributes of a document that may hold a ref
 * @param path state-root-relative path of the document
 * @returns attribute names across the kind's root and entities, empty for a path that is not a state document
 */
export function refAttributesOf(path: string): readonly string[] {
  const kind = kindForPath(path);

  if (kind === undefined) return [];

  const known = cache.get(kind);

  if (known !== undefined) return known;

  const names = new Set<string>();

  for (const rule of Object.values(STATE_DOCUMENTS[kind].nodes) as readonly { readonly attributes: unknown }[]) {
    collect(rule.attributes as Schema, names);
  }

  const listed = [...names];

  cache.set(kind, listed);

  return listed;
}

/**
 * adds the string-valued attribute names an object-shaped schema declares
 * @param schema an attribute schema: an object, or a union or intersection of objects
 * @param names where names are added
 */
function collect(schema: Schema, names: Set<string>): void {
  const def = schema._zod.def;

  for (const option of def.options ?? []) collect(option, names);

  if (def.left !== undefined) collect(def.left, names);

  if (def.right !== undefined) collect(def.right, names);

  for (const [name, value] of Object.entries(def.shape ?? {})) {
    if (isText(value)) names.add(name);
  }
}

/**
 * tells whether a schema accepts free text, alone or in a list
 * @param schema one attribute's schema
 * @returns true for a string without a format (a timestamp or URL is not a ref), also inside optional, list, or branded wrappers
 */
function isText(schema: Schema): boolean {
  const def = schema._zod.def;

  if (def.type === "string") return def.format === undefined;

  const inner = def.innerType ?? def.element ?? def.in;

  return inner !== undefined && isText(inner);
}
