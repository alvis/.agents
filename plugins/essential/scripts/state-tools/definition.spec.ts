import { describe, expect, it } from "vitest";
import { z } from "zod@4.6.7";
import { publish } from "./definition.ts";

/** the description one field is published with */
function described(field: z.ZodType, unpublished?: ReadonlySet<string>): string | undefined {
  return (publish(z.strictObject({ field }), unpublished).properties.field as { description?: string }).description;
}

describe("published tool definitions", () => {
  it("should keep the name, type and description of a plain field, and which are required", () => {
    expect(publish(z.strictObject({ stream: z.string().describe("Work ID"), limit: z.int().positive().optional() }))).toEqual({
      type: "object",
      properties: { stream: { type: "string", description: "Work ID" }, limit: { type: "integer" } },
      required: ["stream"],
      additionalProperties: false,
    });
  });

  it("should publish the values of a fixed choice as values", () => {
    const { properties } = publish(z.strictObject({ view: z.enum(["brief", "task"]).describe("What to read").optional() }));

    expect(properties.view).toEqual({ enum: ["brief", "task"], description: "What to read" });
  });

  it("should say what every array holds, and list each type a field takes", () => {
    const { properties } = publish(z.strictObject({ refs: z.union([z.string(), z.array(z.string())]), reads: z.array(z.strictObject({ ref: z.string() })), headings: z.union([z.string(), z.array(z.union([z.string(), z.strictObject({ path: z.string() })]))]) }));

    expect(properties.refs).toEqual({ type: ["string", "array"], items: { type: "string" } });
    expect(properties.reads).toEqual({ type: "array", items: { type: "object" }, description: "[{ref}]" });
    expect(properties.headings).toMatchObject({ type: ["string", "array"], items: { type: ["string", "object"] } });
  });

  it("should show every example of a value, whether a field holds it or nests it", () => {
    const uri = z.string().meta({ description: "Where", examples: ["report.md", "https://example.org/1"] });

    expect(described(uri)).toBe('Where: "report.md" | "https://example.org/1"');
    expect(described(z.strictObject({ uri }))).toBe('{uri:"report.md" | "https://example.org/1"}');
    expect(described(z.array(z.string()).meta({ examples: [["ev-tests"]] }))).toBe('["ev-tests"]');
  });

  it("should write a nested shape as an agent types it", () => {
    const shape = z.strictObject({
      ref: z.string().meta({ examples: ["task-A"] }),
      note: z.string().optional(),
      done: z.boolean(),
      state: z.enum(["open", "closed"]).optional(),
      kind: z.literal("task"),
      revision: z.union([z.string(), z.number()]),
      tags: z.array(z.string()),
    });

    expect(described(shape.describe("A node"))).toBe('A node: {ref:"task-A", note?, done:boolean, state?:"open|closed", kind:"task", revision:text | number, tags:[text]}');
  });

  it("should put alternatives chosen by purpose one to a line, each with its purpose", () => {
    const ops = z.union([z.strictObject({ start: z.string() }).describe("Begins it"), z.strictObject({ remove: z.string() })]);

    expect(described(z.array(ops))).toBe("[{start} Begins it\n{remove}]");
    expect(described(z.union([z.strictObject({ from: z.string() }), z.strictObject({ to: z.string() })]))).toBe("{from} | {to}");
  });

  it("should define a named shape once, however often a field uses it", () => {
    const proof = z.strictObject({ uri: z.string() }).meta({ term: "P", description: "A proof" });

    expect(described(z.strictObject({ first: proof, rest: z.array(proof) }))).toBe("{first:P, rest:[P]}\nP: {uri}. A proof");
  });

  it("should print a given notation in place of the derived one, and leave out unpublished fields", () => {
    const shape = z.strictObject({ attrs: z.record(z.string(), z.unknown()).meta({ notation: "{…}" }), hash: z.string().optional() });

    expect(described(shape, new Set(["hash"]))).toBe("{attrs:{…}}");
  });
});
