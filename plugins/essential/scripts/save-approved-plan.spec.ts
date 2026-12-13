import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { canonicalBytes, charter, digest, expectRefused, firstSave, originalPlan, output, padTo, pristineSandbox, projectedGoal, projectedRemainder, projectedState, save, savedSandbox, stream, transactionOutcome } from "./save-approved-plan-test-support.ts";
import { approvalOf, loadStateGraph } from "./state-codec.ts";

// a save runs several seconds of subprocesses, which a loaded CI runner stretches to several times as long
describe("cmd:save-approved-plan", { timeout: 60_000 }, () => {
  describe("a first save", () => {
    it("should save exact bytes with an immutable approval snapshot", () => {
      const { sandbox, result } = firstSave();
      const sha256 = digest(originalPlan);

      expect(result).toMatchObject({ status: "saved", sha256, plan_path: resolve(sandbox.work, "plan.mdcx") });
      expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
      expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${sha256}.txt`), "utf8")).toBe(originalPlan);
      expect(JSON.parse(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${sha256}.json`), "utf8"))).toMatchObject({ sha256 });
    });

    it("should approve the charter and plan it saves through approval nodes bound to the receipt", () => {
      const { sandbox, result } = firstSave();
      const state = resolve(sandbox.work, "../..");
      const approvals = "works/approved-hook/approvals.mdcx";
      const graph = loadStateGraph(state, ["works/approved-hook/goal.mdcx", "works/approved-hook/plan.mdcx", approvals]);
      const receipt = readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${String(result.sha256)}.json`), "utf8");

      expect(graph.issues).toEqual([]);
      expect(result.generated_files).toContain(resolve(state, approvals));
      for (const path of ["works/approved-hook/goal.mdcx", "works/approved-hook/plan.mdcx"])
        expect(approvalOf(graph, path)).toMatchObject({
          approved: true,
          decision: {
            attributes: {
              approver: "../../actors.mdcx#owner",
              receipt: { uri: `artifacts/plan-approvals/${String(result.sha256)}.json`, hash: `file:sha256:${digest(receipt)}` },
            },
          },
        });
    });

    it("should retain immutable projection evidence bound to the original approval", () => {
      const { sandbox, result } = firstSave();
      const eventId = digest("codex:turn-approved");
      const directory = resolve(sandbox.work, "artifacts/plan-approvals");
      const event = JSON.parse(readFileSync(resolve(directory, "events", `${eventId}.json`), "utf8"));

      expect(event.sha256).toBe(result.sha256);
      for (const [name, bytes] of Object.entries({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder })) {
        expect(event.projections[name]).toMatchObject({ sha256: digest(bytes) });
        expect(readFileSync(resolve(directory, "projections", `${digest(bytes)}.txt`), "utf8")).toBe(bytes);
      }
      expect(JSON.parse(readFileSync(resolve(directory, "events", `${eventId}.published.json`), "utf8"))).toEqual(event);
    });

    it("should author the charter when the stream has none yet", () => {
      const sandbox = pristineSandbox();
      rmSync(resolve(sandbox.work, "goal.mdcx"));

      expect(output(save(sandbox)).status).toBe("saved");
      expect(canonicalBytes(sandbox)).toEqual({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder });
    });

    it("should accept presentation text beyond, and projections at exactly, the 16384-byte work-Markdown limit", () => {
      const sandbox = pristineSandbox();
      const presentation = "# Approved presentation\n" + "Detailed rationale.\n".repeat(2_000);
      const boundary = { "goal.mdcx": padTo(projectedGoal, 16_384), "state.mdcx": padTo(projectedState, 16_384), "plan.mdcx": padTo(projectedRemainder, 16_384) };
      writeFileSync(sandbox.input, presentation);
      writeFileSync(sandbox.goal, boundary["goal.mdcx"]);
      writeFileSync(sandbox.state, boundary["state.mdcx"]);
      writeFileSync(sandbox.remainder, boundary["plan.mdcx"]);

      const result = output(save(sandbox));

      expect(canonicalBytes(sandbox)).toEqual(boundary);
      expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${String(result.sha256)}.txt`), "utf8")).toBe(presentation);
    });

    it("should persist to the default tree when invoked from a linked worktree", () => {
      const sandbox = pristineSandbox();
      const git = (...args: string[]): void => {
        const result = spawnSync("git", args, { cwd: sandbox.root, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
      };
      git("-c", "commit.gpgsign=false", "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "test: fixture");
      const linked = resolve(sandbox.root, "linked");
      git("worktree", "add", "--detach", linked, "HEAD");

      const result = output(save(sandbox, { cwd: linked }));

      expect(result.plan_path).toBe(resolve(sandbox.work, "plan.mdcx"));
      expect(existsSync(resolve(linked, ".state"))).toBe(false);
    });
  });

  describe("a repeated save of the same approval", () => {
    it("should leave the plan, approvals, and evidence untouched", () => {
      const sandbox = savedSandbox();
      const plan = resolve(sandbox.work, "plan.mdcx");
      const approvals = resolve(sandbox.work, "approvals.mdcx");
      const before = { mtime: statSync(plan).mtimeMs, approvals: readFileSync(approvals, "utf8") };

      expect(output(save(sandbox))).toMatchObject({ status: "unchanged", generated_files: [] });
      expect({ mtime: statSync(plan).mtimeMs, approvals: readFileSync(approvals, "utf8") }).toEqual(before);
    });

    it("should preserve live execution progress on a completed same-event retry", () => {
      const sandbox = savedSandbox();
      writeFileSync(resolve(sandbox.work, "goal.mdcx"), charter("Goal with current workspace anchor."));
      writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Task finished."));
      const before = canonicalBytes(sandbox);

      expect(output(save(sandbox))).toMatchObject({ status: "unchanged", generated_files: [] });
      expect(canonicalBytes(sandbox)).toEqual(before);
    });
  });

  describe("a refused save", () => {
    it("should refuse to save without the state root's actors, writing nothing", () => {
      const sandbox = pristineSandbox();
      rmSync(resolve(sandbox.work, "../../actors.mdcx"));

      expectRefused(save(sandbox), /actors\.mdcx/);
      expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
      expect(existsSync(resolve(sandbox.work, "artifacts"))).toBe(false);
    });

    it("should reject a foreign lease without persisting a plan", () => {
      const sandbox = pristineSandbox();

      expectRefused(save(sandbox, { token: "foreign" }), /lease/i);
      expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
    });

    it("should require a network remote to locate the state root", () => {
      const sandbox = pristineSandbox();
      expect(spawnSync("git", ["-C", sandbox.root, "remote", "remove", "origin"]).status).toBe(0);

      expectRefused(save(sandbox), /workspace resolution refused.*remote_required/s);
      expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
    });

    it("should reject an empty approval source", () => {
      const sandbox = pristineSandbox();

      expectRefused(save(sandbox, { source: "" }), /source/i);
      expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
    });

    it("should refuse content fingerprints as approval event identities", () => {
      const sandbox = pristineSandbox();

      expectRefused(save(sandbox, { source: "fingerprint:codex:UserPromptSubmit:content-hash" }), /fingerprint|event identity/);
      expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
    });

    it("should refuse conflicting immutable evidence", () => {
      const sandbox = pristineSandbox();
      const directory = resolve(sandbox.work, "artifacts/plan-approvals");
      mkdirSync(directory, { recursive: true });
      const snapshot = resolve(directory, `${digest(originalPlan)}.txt`);
      writeFileSync(snapshot, "conflicting bytes");

      expectRefused(save(sandbox), /snapshot.*conflicts/i);
      expect(readFileSync(snapshot, "utf8")).toBe("conflicting bytes");
      expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
    });

    // one staging loop reads all four inputs; each row empties or corrupts a different one, covering both the whitespace-only and the undecodable refusal
    it.each([
      ["input", Buffer.from("")],
      ["goal", Buffer.from([0xff])],
      ["state", Buffer.from(" \n")],
      ["remainder", Buffer.from([0xff])],
    ] as const)("should reject an empty or invalid UTF-8 %s without changing canonical files", (input, bytes) => {
      const sandbox = pristineSandbox();
      const before = canonicalBytes(sandbox);
      writeFileSync(sandbox[input], bytes);

      expectRefused(save(sandbox), /nonempty UTF-8/);
      expect(canonicalBytes(sandbox)).toEqual(before);
      expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
    });

    it.each(["goal", "state", "remainder"] as const)("should reject oversized %s before writing any approval or canonical file", (projection) => {
      const sandbox = pristineSandbox();
      const before = canonicalBytes(sandbox);
      writeFileSync(sandbox[projection], "x".repeat(16_385));

      expectRefused(save(sandbox), /16384-byte/);
      expect(canonicalBytes(sandbox)).toEqual(before);
      expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
    });

    it("should reject every projection the state codec refuses before any write", () => {
      const sandbox = pristineSandbox();
      const before = canonicalBytes(sandbox);
      for (const projection of ["goal", "state", "remainder"] as const) writeFileSync(sandbox[projection], "# Not a typed state document\n");

      const transaction = transactionOutcome(save(sandbox), 2);

      expect(transaction).toMatchObject({ status: "invalid" });
      expect(new Set((transaction.issues as { path: string }[]).map((issue) => issue.path))).toEqual(new Set(["goal.mdcx", "state.mdcx", "plan.mdcx"].map((name) => `works/approved-hook/${name}`)));
      expect(canonicalBytes(sandbox)).toEqual(before);
      expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
    });

    it("should refuse a projection set whose current task the plan does not define before any write", () => {
      const sandbox = pristineSandbox();
      const before = canonicalBytes(sandbox);
      writeFileSync(sandbox.state, stream("Implement the hook.").replace("currentTask: task-LFE", "currentTask: task-ZZZ"));

      expect(transactionOutcome(save(sandbox), 2)).toMatchObject({ status: "invalid" });
      expect(canonicalBytes(sandbox)).toEqual(before);
      expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
    });

    it("should exit 6 without writing while the stream still holds legacy Markdown state", () => {
      const sandbox = pristineSandbox();
      rmSync(resolve(sandbox.work, "state.mdcx"));
      writeFileSync(resolve(sandbox.work, "state.md"), "# Legacy state\n");
      const before = canonicalBytes(sandbox);

      const result = save(sandbox);

      expect(result.status).toBe(6);
      expect(JSON.parse(String(result.stdout))).toEqual({ status: "legacy_stream", issues: [expect.objectContaining({ code: "legacy_stream", path: expect.stringMatching(/state\.md$/) })] });
      expect(canonicalBytes(sandbox)).toEqual(before);
      expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
    });

    it("should refuse a symlink target without changing the external file", () => {
      const sandbox = pristineSandbox();
      const external = resolve(sandbox.root, "external.md");
      writeFileSync(external, "Unrelated content.\n");
      symlinkSync(external, resolve(sandbox.work, "plan.mdcx"));

      expect(transactionOutcome(save(sandbox), 2)).toEqual({ status: "invalid", issues: [expect.objectContaining({ code: "graph_violation", path: "works/approved-hook/plan.mdcx" })] });
      expect(readFileSync(external, "utf8")).toBe("Unrelated content.\n");
    });
  });
});
