import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { canonicalBytes, charter, defaultSource, digest, expectRefused, originalPlan, output, plan, projectedRemainder, save, savedSandbox, stream } from "./save-approved-plan-test-support.ts";
import { approvalOf, loadStateGraph } from "./state-codec.ts";

// a save runs several seconds of subprocesses, which a loaded CI runner stretches to several times as long
describe("cmd:save-approved-plan", { timeout: 60_000 }, () => {
  describe("a save after an earlier approval", () => {
    it("should refuse a superseded replay, then re-approve earlier bytes dated by the save that records them", () => {
      const sandbox = savedSandbox();
      const firstSha = digest(originalPlan);
      const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${firstSha}.json`);
      writeFileSync(receipt, JSON.stringify({ ...JSON.parse(readFileSync(receipt, "utf8")), recorded_at: "2020-01-01T00:00:00Z" }));
      const revised = plan("Different delivery.");
      writeFileSync(sandbox.input, "# Revised plan\nDifferent delivery.\n");
      writeFileSync(sandbox.remainder, revised);

      expect(output(save(sandbox, { source: "codex:turn-revised" })).status).toBe("saved");
      expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${firstSha}.txt`), "utf8")).toBe(originalPlan);
      expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(revised);

      writeFileSync(sandbox.input, originalPlan);
      writeFileSync(sandbox.remainder, projectedRemainder);

      expectRefused(save(sandbox), /stale approval event/);
      expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(revised);

      const started = Date.now() - 1_000; // decidedAt has whole-second precision

      expect(output(save(sandbox, { source: "codex:turn-reapproved" })).status).toBe("saved");
      expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);

      const { decision } = approvalOf(loadStateGraph(resolve(sandbox.work, "../.."), "works/approved-hook/plan.mdcx"), "works/approved-hook/plan.mdcx");
      const approved = decision?.attributes.state === "approved" ? decision.attributes : undefined;

      expect(approved?.receipt?.uri).toBe(`artifacts/plan-approvals/${firstSha}.json`);
      expect(Date.parse(String(approved?.decidedAt))).toBeGreaterThanOrEqual(started);
    });

    it("should reject an older event even when its content equals the latest approval", () => {
      const sandbox = savedSandbox();

      expect(output(save(sandbox, { source: "latest-same-content" })).status).toBe("saved");
      expectRefused(save(sandbox), /stale approval event/);
      expect(output(save(sandbox, { source: "fresh-same-content" })).status).toBe("saved");
    });

    it("should accept a fresh approval after live execution progress", () => {
      const sandbox = savedSandbox();
      writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Task finished."));
      writeFileSync(sandbox.input, "# Revised approved delivery\n");
      writeFileSync(sandbox.state, stream("Keep the finished task and add the next task."));

      expect(output(save(sandbox, { source: "fresh-after-progress" })).status).toBe("saved");
      expect(readFileSync(resolve(sandbox.work, "state.mdcx"), "utf8")).toBe(readFileSync(sandbox.state, "utf8"));
    });

    it.each(["input", "goal", "state", "remainder"] as const)("should bind %s bytes to the approval event identity", (input) => {
      const sandbox = savedSandbox();
      const before = canonicalBytes(sandbox);
      writeFileSync(sandbox[input], { input: "# Changed without new approval\n", goal: charter("Changed without approval."), state: stream("Changed without approval."), remainder: plan("Changed without approval.") }[input]);

      expectRefused(save(sandbox), /approval event conflicts/);

      expect(canonicalBytes(sandbox)).toEqual(before);
    });
  });

  describe("a lost approval receipt", () => {
    it("should recover an interrupted receipt before returning unchanged", () => {
      const sandbox = savedSandbox();
      const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${digest(originalPlan)}.json`);
      rmSync(receipt);

      expect(output(save(sandbox)).generated_files).toContain(receipt);
      expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({ sha256: digest(originalPlan) });

      const { decision } = approvalOf(loadStateGraph(resolve(sandbox.work, "../.."), "works/approved-hook/plan.mdcx"), "works/approved-hook/plan.mdcx");

      expect(decision?.attributes.state === "approved" && decision.attributes.receipt?.hash).toBe(`file:sha256:${digest(readFileSync(receipt, "utf8"))}`);
    });

    it("should refuse to rebuild a lost receipt whose bytes would not match the hash its nodes bind", () => {
      const sandbox = savedSandbox();
      const sha256 = digest(originalPlan);
      const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${sha256}.json`);
      const approvals = resolve(sandbox.work, "approvals.mdcx");
      const recordedAt = String((JSON.parse(readFileSync(receipt, "utf8")) as { recorded_at: string }).recorded_at);
      // a save that crashed after writing the receipt at T1 left its retry to date the nodes T2
      writeFileSync(approvals, readFileSync(approvals, "utf8").replaceAll(`decidedAt: ${recordedAt}`, "decidedAt: 2026-01-02T03:04:05Z"));
      rmSync(receipt);
      const before = readFileSync(approvals, "utf8");

      const result = save(sandbox);

      expect(result.status).not.toBe(0);
      expect(JSON.parse(String(result.stdout))).toMatchObject({ status: "error", error: expect.stringContaining(`${sha256}.json`) });
      expect(existsSync(receipt)).toBe(false);
      expect(readFileSync(approvals, "utf8")).toBe(before);
    });

    it("should retain the earliest approval source when recovering a receipt after reapproval", () => {
      const sandbox = savedSandbox();
      output(save(sandbox, { source: "reapproved-submission" }));
      const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${digest(originalPlan)}.json`);
      rmSync(receipt);

      output(save(sandbox, { source: "reapproved-submission" }));

      expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({ source: defaultSource, sha256: digest(originalPlan) });
    });
  });
});
