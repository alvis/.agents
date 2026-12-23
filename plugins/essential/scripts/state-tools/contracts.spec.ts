import { describe, expect, it } from "vitest";
import { z } from "zod@4.6.7";

import { TaskAttributes } from "../state-model/stream.ts";
import { findSchema, invalidAction, readSchema, streamSchema, TASK_EXAMPLE, updateSchema, wire } from "./contracts.ts";
import { PLAN_PREVIEW_HINT } from "./stream.ts";

/** nested fields the definitions leave out: the tools fill them in, and only a migrated document holds an `origin` */
const FILLED = new Set(["hash", "origin"]);

/** a tool's published inputs, by name */
type Published = Readonly<Record<string, { readonly enum?: readonly string[]; readonly description?: string }>>;

// `searches` describes a batch, whose own fields must not stand in for those of another
const { searches, ...FIND } = published(findSchema);
const READ = published(readSchema);

/** the inputs whose notation sends an agent to others, each with the definitions it then reads */
const REFERRED: Readonly<Record<string, Published>> = {
  searches: FIND,
  items: { ...FIND, ...READ },
  read: { ...FIND, ...READ },
  pullRequests: { submission: published(streamSchema).submission ?? {} },
  ops: published(updateSchema),
};

/**
 * publishes a tool's inputs as an agent receives them
 * @param schema the tool's contract
 * @returns each input's definition
 */
function published(schema: z.ZodType): Published {
  return wire(schema)["~standard"].jsonSchema.input().properties as Published;
}

/**
 * collects what an input may hold
 * @param node the input's JSON Schema, or one node of it
 * @returns the name of every nested field, as often as the shapes that hold it, and every fixed value and example
 */
function acceptedBy(node: z.core.JSONSchema.BaseSchema): { readonly fields: readonly string[]; readonly values: readonly string[] } {
  const named = Object.entries(node.properties ?? {}).filter(([name]) => !FILLED.has(name));
  const inner = [...named.map(([, field]) => field), ...(node.anyOf ?? node.oneOf ?? []), node.items, node.additionalProperties]
    .filter((child) => typeof child === "object")
    .map((child) => acceptedBy(child as z.core.JSONSchema.BaseSchema));
  const fields = [...named.map(([name]) => name), ...inner.flatMap((child) => child.fields)];

  return {
    // a notation written by hand names a shape once for every place that takes it
    fields: "notation" in node ? [...new Set(fields)] : fields,
    values: [...[...(node.enum ?? []), ...(node.const === undefined ? [] : [node.const]), ...((node.examples ?? []) as unknown[]).flat()].map(String), ...inner.flatMap(({ values }) => values)],
  };
}

/**
 * reads what a description shows an agent
 * @param description the text
 * @returns the fields written between the braces of its notation, as often as they are, and the values it quotes, or writes bare as a number or `true`
 */
function shownBy(description: string): { readonly fields: readonly string[]; readonly values: ReadonlySet<string> } {
  let depth = 0;
  const braced = [...description].filter((character) => {
    const inside = depth > 0;

    if (character === "{") depth++;
    if (character === "}") depth--;

    return inside || depth > 0;
  }).join("");

  return {
    fields: [...braced.matchAll(/(?<=[{ ])(\w+)\??(?=[:,}])/g)].map(([, name]) => name as string),
    values: new Set([...[...description.matchAll(/"([^"]*)"/g)].flatMap(([, quoted]) => (quoted as string).split("|")), ...(description.match(/\b(?:true|\d+)\b/g) ?? [])]),
  };
}

/**
 * lists what an agent could not learn about an input
 * @param input the input's JSON Schema
 * @param description what its own definition says
 * @param referred the inputs that definition sends an agent to
 * @returns each nested field, fixed value and example that is not shown; a field two shapes hold has to be shown twice
 */
function unshown(input: z.core.JSONSchema.BaseSchema, description: string, referred: Published = {}): readonly string[] {
  const accepted = acceptedBy(input);
  const shown = shownBy([description, ...Object.values(referred).map((other) => other.description ?? "")].join("\n"));
  const values = new Set([...shown.values, ...Object.values(referred).flatMap((other) => other.enum ?? [])]);
  const fields = [...Object.keys(referred), ...shown.fields];
  const missing = accepted.fields.filter((name) => {
    const at = fields.indexOf(name);

    if (at >= 0) fields.splice(at, 1);

    return at < 0;
  });

  return [...missing, ...accepted.values.filter((value) => !values.has(value))];
}

describe("state wire contracts", () => {
  it("should keep absolute approval paths out of check-plan", () => {
    const preview = (plan: string) => invalidAction(streamSchema.parse({ action: "check-plan", plan }));

    expect(preview("# Goal\nShip billing")).toBeUndefined();
    expect(preview("artifacts/plan-approvals/" + "a".repeat(64) + ".txt")).toBeUndefined();
    expect(preview("/tmp/approved.md")).toBe(PLAN_PREVIEW_HINT);
    expect(preview("artifacts/plan-approvals/../../approved.md")).toBe(PLAN_PREVIEW_HINT);
    expect(invalidAction({ action: "approve-plan", plan: "/tmp/approved.md", source: "submission-1" })).toBeUndefined();
  });

  it("should take a retrospective as multiline text or an absolute path, and nothing else beside it", () => {
    const publish = (input: Record<string, string>) => invalidAction(streamSchema.parse({ action: "publish", ...input }));
    const park = (input: Record<string, string>) => invalidAction(streamSchema.parse({ action: "park", ...input }));
    const unpark = (input: Record<string, string>) => invalidAction(streamSchema.parse({ action: "unpark", ...input }));

    expect(publish({ retrospective: "---\nschema: essential.state/v1\n---\n# Done" })).toBeUndefined();
    expect(publish({ retrospective: "/tmp/retrospective.mdcx" })).toBeUndefined();
    expect(publish({})).toBe("publish needs retrospective");
    expect(publish({ retrospective: "journals/essential/retrospective.mdcx" })).toBe("publish needs multiline text or an absolute retrospective path");
    expect(publish({ retrospective: "/tmp/retrospective.mdcx", plan: "# Goal\nShip billing" })).toBe("publish does not accept plan");

    expect(park({ reason: "Provider API closed", retrospective: "/tmp/retrospective.mdcx" })).toBeUndefined();
    expect(park({ reason: "Provider API closed" })).toBe("park needs retrospective");
    expect(park({ reason: "Provider API closed", retrospective: "retrospective.mdcx" })).toBe("park needs multiline text or an absolute retrospective path");
    expect(park({ retrospective: "/tmp/retrospective.mdcx" })).toBe("park needs reason");
    expect(park({ reason: "Provider API closed", retrospective: "/tmp/retrospective.mdcx", summary: "Parked." })).toBe("park does not accept summary");

    expect(unpark({ stream: "atlas-billing" })).toBeUndefined();
    expect(unpark({})).toBe("unpark needs stream");
    expect(unpark({ stream: "atlas-billing", reason: "Resumed." })).toBe("unpark does not accept reason");
  });

  it("should take a check scope of work or state, and no stream beside the state scope", () => {
    const check = (input: Record<string, string>) => {
      const parsed = streamSchema.safeParse({ action: "check", ...input });

      return parsed.success ? invalidAction(parsed.data) : "schema";
    };

    expect([check({}), check({ stream: "demo" }), check({ scope: "work", stream: "demo" }), check({ scope: "state" })]).toEqual([undefined, undefined, undefined, undefined]);
    expect([check({ scope: "state", stream: "demo" }), check({ scope: "everything" })]).toEqual(["check scope state takes no stream", "schema"]);
    expect(invalidAction({ action: "status", scope: "state" })).toBe("status does not accept scope");
  });

  it("should parse every declared example with its owning schema", () => {
    for (const schema of [findSchema, readSchema, updateSchema, streamSchema]) {
      z.toJSONSchema(schema, {
        io: "input",
        override({ zodSchema, jsonSchema }) {
          for (const example of jsonSchema.examples ?? []) {
            const result = z.safeParse(zodSchema, example);

            expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
          }
        },
      });
    }
  });

  it.each([
    { tool: "state_find", schema: findSchema },
    { tool: "state_read", schema: readSchema },
    { tool: "state_update", schema: updateSchema },
    { tool: "state_stream", schema: streamSchema },
  ])("should show every field, fixed value, and example of each $tool input in its own definition", ({ schema }) => {
    const accepted = z.toJSONSchema(schema, { io: "input" }).properties ?? {};
    // each op has its own line, checked below
    const { ops, ...inputs } = accepted;
    const definitions = published(schema);
    const missing = Object.entries(inputs).flatMap(([name, input]) => {
      const { enum: choices, description = "" } = definitions[name] ?? {};

      return choices === undefined ? unshown(input as z.core.JSONSchema.BaseSchema, description, REFERRED[name]).map((item) => `${name}: ${item}`) : [];
    });

    expect(Object.keys(definitions).toSorted()).toEqual(Object.keys(accepted).toSorted());
    expect(missing).toEqual([]);
  });

  it("should show every field, fixed value, and example of each op on its own line", () => {
    const { ops } = z.toJSONSchema(updateSchema, { io: "input" }).properties ?? {};
    const forms = ((ops as z.core.JSONSchema.JSONSchema).items as z.core.JSONSchema.JSONSchema).anyOf ?? [];
    const lines = (published(updateSchema).ops?.description ?? "").split("\n");
    const terms = new Map(lines.flatMap((line) => (/^[A-Z]: /.test(line) ? [[line[0], line] as const] : [])));
    const missing = forms.flatMap((op, index) => {
      const line = lines[index] ?? "";
      const used = [...line.matchAll(/(?<=[:[])[A-Z](?=[\],}])/g)].map(([term]) => terms.get(term) ?? "");
      // the lead of ops says which ops take these two
      const { doc, slug, ...properties } = op.properties ?? {};

      return unshown({ ...op, properties }, [line, ...used].join("\n")).map((item) => `${line}: ${item}`);
    });

    expect(lines).toHaveLength(forms.length + terms.size);
    expect(missing).toEqual([]);
  });

  it("should show new tasks by an example the state model accepts", () => {
    expect(TaskAttributes.safeParse(TASK_EXAMPLE).error).toBeUndefined();
  });

  it("should report errors on the intended transition and reject calendar-only read boundaries", () => {
    for (const status of ["accepted", "rejected"]) {
      const result = wire(updateSchema)["~standard"].validate({ ops: [{ decide: "INVALID", status }] });

      expect(result).toMatchObject({ issues: [{ path: ["ops", 0, "decide"] }] });
    }

    const invalid = wire(updateSchema)["~standard"].validate({ ops: [{ decide: "billing", status: "accepted", affects: 3 }] });
    const rejected = wire(updateSchema)["~standard"].validate({ ops: [{ decide: "billing", status: "rejected", affects: ["task-REL01"] }] });

    expect(invalid).toMatchObject({ issues: [{ path: ["ops", 0, "affects"] }] });
    expect(rejected).toMatchObject({ issues: [{ path: ["ops", 0], message: expect.stringContaining("affects") }] });

    for (const field of ["since", "until"]) {
      expect(readSchema.safeParse({ [field]: "2026-12-17" }).success).toBe(false);
      expect(readSchema.safeParse({ [field]: "event-1-1" }).success).toBe(true);
    }
  });

  it("should judge an op by the form the agent wrote, naming each problem once", () => {
    const judge = (op: unknown) => wire(updateSchema)["~standard"].validate({ ops: [op] });
    const decision = { decide: "cache", status: "accepted", headline: "Cache in memory", decision: "Cache results.", rationale: "Disk outlives state.", provenance: ["User, in chat"] };

    expect(judge({ ...decision, alternatives: ["No cache"], tradeoffs: ["Stale results"] })).toEqual({ value: expect.anything() });
    // the acceptance form would blame the headline instead
    expect(judge({ ...decision, tradeoffs: "Stale results", affects: "task-REL01" })).toMatchObject({ issues: [{ path: ["ops", 0, "tradeoffs"] }, { path: ["ops", 0, "affects"] }] });
  });

  it("should accept a single evidence ref only in an unambiguous finish", () => {
    const finish = { finish: "task-REL01", proof: "ev-tests" };
    const input = { ops: [finish] };

    expect(wire(updateSchema)["~standard"].validate(input)).toEqual({ value: input });

    for (const extra of [{ summary: "Done" }, { evidence: ["ev-other"] }, { proof: "not-evidence" }]) {
      expect(updateSchema.safeParse({ ops: [{ ...finish, ...extra }] }).success).toBe(false);
    }
  });

  it("should keep signed strings byte-for-byte and reject invalid calendar values", () => {
    const input = { stream: "demo", ops: [{ record: "sync", subject: "test", summary: "  synced  " }] };

    expect(wire(updateSchema)["~standard"].validate(input)).toEqual({ value: input });
    expect(streamSchema.safeParse({ action: "complete", summary: " \t " }).success).toBe(false);

    for (const completedAt of ["2026-12-17", "2026-12-17T15:56:00+01:00", "2026-02-30T00:00:00Z"]) {
      expect(streamSchema.safeParse({ action: "complete", completedAt }).success).toBe(false);
    }

    expect(invalidAction({ action: "status", takeover: true })).toBe("status does not accept takeover");
  });
});
