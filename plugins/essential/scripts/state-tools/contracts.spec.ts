import { describe, expect, it } from "vitest";
import { z } from "zod@4.6.7";
import { findSchema, invalidAction, readSchema, streamSchema, updateSchema, wire } from "./contracts.ts";

import { PLAN_PREVIEW_HINT } from "./stream.ts";

describe("state wire contracts", () => {
  it("should keep absolute approval paths out of check-plan", () => {
    const preview = (plan: string) => invalidAction(streamSchema.parse({ action: "check-plan", plan }));
    expect(preview("# Goal\nShip billing")).toBeUndefined();
    expect(preview("artifacts/plan-approvals/" + "a".repeat(64) + ".txt")).toBeUndefined();
    expect(preview("/tmp/approved.md")).toBe(PLAN_PREVIEW_HINT);
    expect(preview("artifacts/plan-approvals/../../approved.md")).toBeTruthy();
    expect(invalidAction({ action: "approve-plan", plan: "/tmp/approved.md", source: "submission-1" })).toBeUndefined();
  });

  it("should take a retrospective as multiline text or an absolute path, and nothing else beside it", () => {
    const publish = (input: Record<string, string>) => invalidAction(streamSchema.parse({ action: "publish", ...input }));
    expect(publish({ retrospective: "---\nschema: essential.state/v1\n---\n# Done" })).toBeUndefined();
    expect(publish({ retrospective: "/tmp/retrospective.mdcx" })).toBeUndefined();
    expect(publish({})).toBe("publish needs retrospective");
    expect(publish({ retrospective: "journals/essential/retrospective.mdcx" })).toBe("publish needs multiline text or an absolute retrospective path");
    expect(publish({ retrospective: "/tmp/retrospective.mdcx", plan: "# Goal\nShip billing" })).toBe("publish does not accept plan");
    const park = (input: Record<string, string>) => invalidAction(streamSchema.parse({ action: "park", ...input }));
    expect(park({ reason: "Provider API closed", retrospective: "/tmp/retrospective.mdcx" })).toBeUndefined();
    expect(park({ reason: "Provider API closed" })).toBe("park needs retrospective");
    expect(park({ reason: "Provider API closed", retrospective: "retrospective.mdcx" })).toBe("park needs multiline text or an absolute retrospective path");
    expect(park({ retrospective: "/tmp/retrospective.mdcx" })).toBe("park needs reason");
    expect(park({ reason: "Provider API closed", retrospective: "/tmp/retrospective.mdcx", summary: "Parked." })).toBe("park does not accept summary");
    const unpark = (input: Record<string, string>) => invalidAction(streamSchema.parse({ action: "unpark", ...input }));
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

  it("should report errors on the intended transition and rejects calendar-only read boundaries", () => {
    for (const status of ["accepted", "rejected"]) {
      const result = wire(updateSchema)["~standard"].validate({ ops: [{ decide: "INVALID", status }] });
      expect(result).toMatchObject({ issues: [{ path: ["ops", 0, "decide"] }] });
    }
    const invalid = wire(updateSchema)["~standard"].validate({ ops: [{ decide: "billing", status: "accepted", affects: 3 }] });
    expect(invalid).toMatchObject({ issues: [{ path: ["ops", 0, "affects"] }] });
    const rejected = wire(updateSchema)["~standard"].validate({ ops: [{ decide: "billing", status: "rejected", affects: ["task-REL01"] }] });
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

  it("should keep signed strings byte-for-byte and rejects invalid calendar values", () => {
    const input = { stream: "demo", ops: [{ record: "sync", subject: "test", summary: "  synced  " }] };
    expect(wire(updateSchema)["~standard"].validate(input)).toEqual({ value: input });
    expect(streamSchema.safeParse({ action: "complete", summary: " \t " }).success).toBe(false);
    for (const completedAt of ["2026-12-17", "2026-12-17T15:56:00+01:00", "2026-02-30T00:00:00Z"]) {
      expect(streamSchema.safeParse({ action: "complete", completedAt }).success).toBe(false);
    }
    expect(invalidAction({ action: "status", takeover: true })).toBeTruthy();
  });
});
