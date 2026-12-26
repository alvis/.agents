/**
 * describes a JSON document once, as fields that both check it and print a
 * blank of it, so the blank always shows what the check accepts
 */

/** a JSON object whose members are not checked yet */
export type JsonObject = Record<string, unknown>;

/** one value of a document */
export interface Field<Value> {
  /** what a blank document shows in the value's place */
  readonly blank: unknown;
  /** checks an untrusted value and returns only its described part */
  readonly read: (input: unknown) => Value;
}

/** the checked value of a field */
export type Read<Source> = Source extends Field<infer Value> ? Value : never;

/** a field that is one value rather than an object or a list */
interface Leaf<Value> extends Field<Value> {
  /** the values it accepts, in words or as a pattern */
  readonly allowed: string;
}

type Members = Readonly<Record<string, Field<unknown>>>;
type Checked<Shape extends Members> = { readonly [Key in keyof Shape]: Read<Shape[Key]> };

function leaf<Value>(description: string, allowed: string, check: (input: unknown) => Value): Leaf<Value> {
  const blank = `<${allowed}>`;

  return {
    allowed,
    blank,
    read(input) {
      if (input === blank) throw new Error(`${description} is not filled in`);

      return check(input);
    },
  };
}

/**
 * describes a nonempty text
 * @param description what the text is, for errors
 * @param when the condition under which a blank asks for it
 * @returns the field
 */
export function text(description: string, when = ""): Leaf<string> {
  return leaf(description, `text ${when}`.trim(), (input) => nonemptyString(input, description));
}

/**
 * describes a text that matches a pattern, which the blank shows
 * @param description what the text is, for errors
 * @param pattern the pattern
 * @returns the field
 */
export function matching(description: string, pattern: RegExp): Leaf<string> {
  return leaf(description, `text matching ${pattern.source}`, (input) => patternString(input, pattern, description));
}

/**
 * describes an integer with a lower bound
 * @param description what the number is, for errors
 * @param minimum the lowest value accepted
 * @returns the field
 */
export function integer(description: string, minimum: number): Leaf<number> {
  return leaf(description, `integer, ${minimum} or more`, (input) => {
    if (!Number.isSafeInteger(input) || (input as number) < minimum) throw new Error(`${description} must be an integer, ${minimum} or more`);

    return input as number;
  });
}

/**
 * describes a boolean
 * @param description what it states, for errors
 * @returns the field
 */
export function flag(description: string): Leaf<boolean> {
  return leaf(description, "true | false", (input) => {
    if (typeof input !== "boolean") throw new Error(`${description} must be a boolean`);

    return input;
  });
}

/**
 * describes a statement the writer must make in person, so a blank asks for it instead of making it
 * @param value the one value accepted
 * @param refusal the error for any other value
 * @returns the field
 */
export function stated<const Value extends boolean>(value: Value, refusal: string): Field<Value> {
  return {
    blank: `<${String(value)}>`,
    read(input) {
      if (input !== value) throw new Error(refusal);

      return value;
    },
  };
}

/**
 * describes a value the document's kind settles, which a blank fills in
 * @param description what the value is, for errors
 * @param value the one value accepted
 * @returns the field
 */
export function constant<const Value extends string>(description: string, value: Value): Field<Value> {
  return {
    blank: value,
    read(input) {
      if (input !== value) throw new Error(`${description} must be ${value}`);

      return value;
    },
  };
}

/**
 * describes one of a few texts
 * @param description what the text is, for errors
 * @param values the texts accepted
 * @returns the field
 */
export function oneOf<const Value extends string>(description: string, values: readonly Value[]): Leaf<Value> {
  return leaf(description, values.join(" | "), (input) => {
    if (!values.includes(input as Value)) throw new Error(`${description} must be one of ${values.join(", ")}`);

    return input as Value;
  });
}

/**
 * lets a field be null
 * @param description what the value is, for errors
 * @param field the field
 * @param when what null or the value depends on, for the blank
 * @returns the field that also accepts null
 */
export function nullable<Value>(description: string, field: Leaf<Value>, when = ""): Leaf<Value | null> {
  return leaf(description, `${field.allowed} | null${when && `; ${when}`}`, (input) => (input === null ? null : field.read(input)));
}

/**
 * lets a member be left out
 * @param description what the value is, for errors
 * @param field the field
 * @param when what leaving it out depends on, for the blank
 * @returns the field that also accepts an absent member
 */
export function optional<Value>(description: string, field: Leaf<Value>, when: string): Leaf<Value | undefined> {
  return leaf(description, `${field.allowed}; ${when}`, (input) => (input === undefined ? undefined : field.read(input)));
}

/**
 * describes an object, whose undescribed members are dropped
 * @param description what the object is, for errors
 * @param members its fields
 * @returns the field
 */
export function record<const Shape extends Members>(description: string, members: Shape): Field<Checked<Shape>> {
  const entries = Object.entries(members);

  return {
    blank: Object.fromEntries(entries.map(([name, field]) => [name, field.blank])),
    read(input) {
      const value = objectValue(input, description);
      const read = entries.map(([name, field]) => [name, field.read(value[name])] as const);

      return Object.fromEntries(read.filter(([, member]) => member !== undefined)) as Checked<Shape>;
    },
  };
}

/**
 * describes a list, whose blank shows how many entries it takes and then one blank entry
 * @param description what the list holds, for errors
 * @param item the field of each entry
 * @param refusal the error for an empty list; an empty list is accepted without it
 * @returns the field
 */
export function list<Value>(description: string, item: Field<Value>, refusal?: string): Field<readonly Value[]> {
  return {
    blank: [`<${refusal === undefined ? "0" : "1"} or more of>`, item.blank],
    read(input) {
      const entries = arrayValue(input, description);
      if (entries.length === 0 && refusal !== undefined) throw new Error(refusal);

      return entries.map((entry, index) => {
        try {
          return item.read(entry);
        } catch (error) {
          throw new Error(`${description}, entry ${index + 1}: ${(error as Error).message}`, { cause: error });
        }
      });
    },
  };
}

/**
 * adds the rules that relate a value's parts to each other
 * @param field the field
 * @param check refuses a value whose parts disagree, by throwing
 * @returns the field with the added rules
 */
export function checked<Value>(field: Field<Value>, check: (value: Value) => void): Field<Value> {
  return {
    ...field,
    read(input) {
      const value = field.read(input);
      check(value);

      return value;
    },
  };
}

/** refuses a list that names one thing twice */
export function assertUnique(values: readonly unknown[]): void {
  if (new Set(values).size !== values.length) throw new Error("duplicate values are not allowed");
}

/** accepts an object */
export function objectValue(input: unknown, description: string): JsonObject {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new Error(`${description} must be an object`);

  return input as JsonObject;
}

/** accepts an array */
export function arrayValue(input: unknown, description: string): readonly unknown[] {
  if (!Array.isArray(input)) throw new Error(`${description} must be an array`);

  return input;
}

/** accepts a text that is not blank */
export function nonemptyString(input: unknown, description: string): string {
  if (typeof input !== "string" || input.trim() === "") throw new Error(`${description} must be a nonempty string`);

  return input;
}

/** accepts a text that matches a pattern */
export function patternString(input: unknown, pattern: RegExp, description: string): string {
  const value = nonemptyString(input, description);
  if (!pattern.test(value)) throw new Error(`${description} is invalid`);

  return value;
}
