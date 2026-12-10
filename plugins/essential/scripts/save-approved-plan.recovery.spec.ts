import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { approvalEvidence, canonicalBytes, defaultSource, digest, expectRefused, interceptWrites, originalPlan, output, pristineSandbox, projectedGoal, projectedRemainder, projectedState, save, savedSandbox, stream, transactionOutcome } from "./save-approved-plan-test-support.ts";

const realScripts = import.meta.dirname;
const eventId = digest(defaultSource);

// a successful save runs several seconds of subprocesses and reached 12.63s on macOS CI; 30s allows over 2x headroom
describe("cmd:save-approved-plan", { timeout: 30_000 }, () => {
  describe("an interrupted publication", () => {
    it("should resolve an interrupted publication before accepting a newer event", () => {
      const sandbox = savedSandbox();
      rmSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.published.json`));
      writeFileSync(sandbox.input, "# Newer plan\n");

      expectRefused(save(sandbox, { source: "event-newer" }), /pending approval publication/);
      expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);

      writeFileSync(sandbox.input, originalPlan);

      expect(output(save(sandbox)).status).toBe("saved");
      expect(output(save(sandbox)).status).toBe("unchanged");
    });

    // state-transaction.spec owns restore order per failing write; the last target fails after both earlier writes, restoring replaced and removing created files
    it("should roll back a projection commit failing at its last write and publish its pending event on retry", () => {
      const sandbox = pristineSandbox();
      const executable = interceptWrites(sandbox);
      const before = canonicalBytes(sandbox);
      const sha256 = digest(originalPlan);

      expect(transactionOutcome(save(sandbox, { executable, environment: { REAL_SCRIPTS: realScripts, FAIL_AFTER_TARGET: "state.mdcx" } }), 1)).toMatchObject({ status: "rolled_back", failed: "works/approved-hook/state.mdcx", unrestored: [] });
      expect(canonicalBytes(sandbox)).toEqual(before);

      const priorGoal = before["goal.mdcx"] ?? "";
      const priorState = before["state.mdcx"] ?? "";

      // approval evidence is written before the commit and stays: an unpublished event plus its content-addressed snapshots
      expect(approvalEvidence(sandbox)).toEqual([
        `${sha256}.json`,
        `${sha256}.txt`,
        `events/${eventId}.json`,
        ...[projectedGoal, priorGoal, projectedState, priorState, projectedRemainder].map((bytes) => `projections/${digest(bytes)}.txt`),
      ].sort());

      const event = JSON.parse(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.json`), "utf8"));

      expect(event).toEqual({
        work_id: "approved-hook",
        source: defaultSource,
        sha256,
        previous_sha256: "",
        projections: {
          "goal.mdcx": { sha256: digest(projectedGoal), previous_sha256: digest(priorGoal) },
          "plan.mdcx": { sha256: digest(projectedRemainder), previous_sha256: "" },
          "state.mdcx": { sha256: digest(projectedState), previous_sha256: digest(priorState) },
        },
        revision: 1,
      });
      expect(output(save(sandbox))).toMatchObject({ status: "saved", sha256 });
      expect(canonicalBytes(sandbox)).toEqual({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder });
      expect(JSON.parse(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.published.json`), "utf8"))).toEqual(event);
    });

    it("should refuse third-party drift during interrupted publication recovery", () => {
      const sandbox = pristineSandbox();
      const executable = interceptWrites(sandbox);

      expect(transactionOutcome(save(sandbox, { executable, environment: { REAL_SCRIPTS: realScripts, FAIL_AFTER_TARGET: "goal.mdcx" } }), 1)).toMatchObject({ status: "rolled_back" });

      writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Unrelated writer progress."));
      const before = canonicalBytes(sandbox);

      expectRefused(save(sandbox), /conflict|drift/);
      expect(canonicalBytes(sandbox)).toEqual(before);
    });

    // one staging loop copies all four inputs before any write; every input changes after the first write and none reaches the saved bytes
    it("should freeze every input before publication writes begin", () => {
      const sandbox = pristineSandbox();
      const executable = interceptWrites(sandbox);
      const inputs = [sandbox.input, sandbox.goal, sandbox.state, sandbox.remainder];

      const result = output(save(sandbox, { executable, environment: { REAL_SCRIPTS: realScripts, FREEZE_INPUTS: inputs.join("\n") } }));

      expect(canonicalBytes(sandbox)).toEqual({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder });
      expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${String(result.sha256)}.txt`), "utf8")).toBe(originalPlan);
      expect(inputs.map((input) => readFileSync(input, "utf8"))).toEqual(inputs.map(() => "changed after staging\n"));
    });
  });

  describe("corrupt publication history", () => {
    it("should refuse a gap in publication history without replacing the plan", () => {
      const sandbox = savedSandbox();
      const directory = resolve(sandbox.work, "artifacts/plan-approvals/events");
      for (const suffix of [".json", ".published.json"]) {
        const path = resolve(directory, `${eventId}${suffix}`);
        writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), revision: 3 }));
      }
      writeFileSync(sandbox.input, "# Plan after missing event\n");

      expectRefused(save(sandbox, { source: "event-after-gap" }), /revision history.*incomplete/);
      expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
    });

    it("should refuse a publication receipt that conflicts with its event", () => {
      const sandbox = savedSandbox();
      const path = resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.published.json`);
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), revision: 2 }));
      const before = canonicalBytes(sandbox);

      expectRefused(save(sandbox), /publication receipt/);
      expect(canonicalBytes(sandbox)).toEqual(before);
    });

    it("should refuse missing event history behind a completed publication", () => {
      const sandbox = savedSandbox();
      rmSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.json`));
      const before = canonicalBytes(sandbox);

      expectRefused(save(sandbox), /receipt has no event/);
      expect(canonicalBytes(sandbox)).toEqual(before);
    });

    it("should refuse corrupt immutable projection evidence without rewriting live state", () => {
      const sandbox = savedSandbox();
      writeFileSync(resolve(sandbox.work, "artifacts/plan-approvals/projections", `${digest(projectedState)}.txt`), "Corrupt snapshot.\n");
      const before = canonicalBytes(sandbox);

      expectRefused(save(sandbox), /snapshot.*conflict|evidence.*conflict/);
      expect(canonicalBytes(sandbox)).toEqual(before);
    });
  });
});
