import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { approvalOf, loadStateGraph } from "./state-codec.ts";
import { example } from "./state-codec/test-support.ts";

interface Sandbox {
  readonly root: string;
  readonly home: string;
  readonly work: string;
  readonly input: string;
  readonly goal: string;
  readonly state: string;
  readonly remainder: string;
  readonly token: string;
}

const saver = resolve(import.meta.dirname, "save-approved-plan");
const lease = resolve(import.meta.dirname, "state-lease");

/** a codec-valid charter of the approved-hook stream, distinguished by its goal */
function charter(goal: string): string {
  return example("charter").replaceAll("atlas-billing", "approved-hook").replace("Describe every state document as typed MDCX.", goal);
}

/** a codec-valid stream root of the approved-hook stream, distinguished by its next action */
function stream(nextAction: string): string {
  return example("stream").replaceAll("atlas-billing", "approved-hook").replace("nextAction: Publish the contract pull request.", `nextAction: ${nextAction}`);
}

/** a codec-valid plan remainder of the approved-hook stream, distinguished by its direction */
function plan(direction: string): string {
  return example("plan").replaceAll("atlas-billing", "approved-hook").replace("Fixtures then tests then the design note.", direction);
}

/** pads a document with trailing prose to an exact UTF-8 byte length */
function padTo(source: string, bytes: number): string {
  return `${source}\n${"x".repeat(bytes - Buffer.byteLength(source) - 2)}\n`;
}

const projectedGoal = charter("Deliver the requested hook.");
const projectedState = stream("Implement the hook.");
const projectedRemainder = plan("Implement and verify the hook.");
const originalPlan = "# Approved plan\n\nDeliver the requested hook.\n";

function withSandbox(test: (sandbox: Sandbox) => void): void {
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), "save-approved-plan-")));
  try {
    expect(spawnSync("git", ["init", "--quiet", root]).status).toBe(0);
    expect(spawnSync("git", ["-C", root, "remote", "add", "origin", "git@github.com:Test/Repo.git"]).status).toBe(0);
    // State lives under HOME, so each sandbox gets its own and never touches the real one.
    const home = resolve(root, "home");
    const work = resolve(home, ".agents/states/github.com/test/repo/works/approved-hook");
    mkdirSync(resolve(work, "decisions"), { recursive: true });
    // the stream's completion links this decision, so the graph check needs it on disk
    writeFileSync(resolve(work, "decisions/zod-only.mdcx"), example("decision").replaceAll("atlas-billing", "approved-hook"));
    // approval nodes name their approver in the state root's actors
    writeFileSync(resolve(work, "../../actors.mdcx"), example("actors"));
    writeFileSync(resolve(work, "goal.mdcx"), charter("Approved hook."));
    writeFileSync(resolve(work, "state.mdcx"), stream("Plan the hook."));
    const input = resolve(root, "input.md");
    writeFileSync(input, originalPlan);
    const goal = resolve(root, "goal-input.md");
    const state = resolve(root, "state-input.md");
    const remainder = resolve(root, "remainder-input.md");
    writeFileSync(goal, projectedGoal);
    writeFileSync(state, projectedState);
    writeFileSync(remainder, projectedRemainder);
    const acquired = spawnSync("bash", [lease, "acquire", "--work-dir", work, "--capability", "pm", "--session", "approval-test"], { encoding: "utf8" });
    expect(acquired.status, acquired.stderr).toBe(0);
    const token = (JSON.parse(acquired.stdout) as { token: string }).token;
    test({ root, home, work, input, goal, state, remainder, token });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function save(sandbox: Sandbox, overrides: { readonly token?: string; readonly source?: string; readonly cwd?: string; readonly executable?: string; readonly environment?: NodeJS.ProcessEnv } = {}): ReturnType<typeof spawnSync> {
  const result = spawnSync(overrides.executable ?? saver, ["--work-id", "approved-hook", "--token", overrides.token ?? sandbox.token, "--plan-file", sandbox.input, "--goal-file", sandbox.goal, "--state-file", sandbox.state, "--remainder-file", sandbox.remainder, "--source", overrides.source ?? "codex:turn-approved"], { cwd: overrides.cwd ?? sandbox.root, env: { ...process.env, HOME: sandbox.home, ...overrides.environment }, encoding: "utf8" });
  expect(result.error).toBeUndefined();
  return result;
}

function output(result: ReturnType<typeof spawnSync>): Record<string, unknown> {
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`).toBe(0);
  return JSON.parse(String(result.stdout)) as Record<string, unknown>;
}

function expectRefused(result: ReturnType<typeof spawnSync>, reason: RegExp): void {
  expect(result.status).not.toBe(0);
  expect(JSON.parse(String(result.stdout))).toEqual({ status: "error", error: expect.stringMatching(reason) });
}

/** asserts a refusal by exit code and returns the projection transaction's JSON outcome */
function transactionOutcome(result: ReturnType<typeof spawnSync>, exitCode: number): Record<string, unknown> {
  expect(result.status, String(result.stdout)).toBe(exitCode);
  const refusal = JSON.parse(String(result.stdout)) as { status: string; transaction: Record<string, unknown> };
  expect(refusal.status).toBe("error");
  return refusal.transaction;
}

/** sha256 of UTF-8 text, as approval evidence names it */
function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** every file under the approval evidence directory, relative to it and sorted */
function approvalEvidence(sandbox: Sandbox): string[] {
  const directory = resolve(sandbox.work, "artifacts/plan-approvals");
  return readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(directory, resolve(entry.parentPath, entry.name))).sort();
}

function interceptWrites(sandbox: Sandbox): string {
  const directory = resolve(sandbox.root, "intercepted-scripts");
  mkdirSync(directory);
  const executable = resolve(directory, "save-approved-plan");
  copyFileSync(saver, executable);
  for (const command of ["resolve-state-workspace", "state-lease", "state-approvals.ts"]) {
    const path = resolve(directory, command);
    writeFileSync(path, `#!/usr/bin/env bash
exec "$REAL_SCRIPTS/${command}" "$@"
`);
    chmodSync(path, 0o755);
  }
  // the transaction resolves state-write beside itself, so a copy bound to the real codec reaches the intercepting writer
  const transaction = resolve(directory, "state-transaction.ts");
  writeFileSync(transaction, readFileSync(resolve(import.meta.dirname, "state-transaction.ts"), "utf8").replaceAll('"./state-codec.ts"', JSON.stringify(resolve(import.meta.dirname, "state-codec.ts"))));
  chmodSync(transaction, 0o755);
  const writer = resolve(directory, "state-write");
  writeFileSync(writer, `#!/usr/bin/env bash
set -euo pipefail
args=("$@")
target=""
while [[ $# -gt 0 ]]; do
  if [[ "$1" == --target ]]; then target="$2"; break; fi
  shift
done
"$REAL_SCRIPTS/state-write" "\${args[@]}"
if [[ -n "\${FREEZE_INPUT:-}" ]]; then
  printf 'changed after staging\\n' > "$FREEZE_INPUT"
fi
# the first write to the target replaces it, then fails as a failed checkpoint record would; its restore then succeeds
if [[ "$target" == "\${FAIL_AFTER_TARGET:-}" && ! -e "$0.failed" ]]; then : > "$0.failed"; exit 1; fi
`);
  chmodSync(writer, 0o755);
  return executable;
}

function canonicalBytes(sandbox: Sandbox): Record<string, string | null> {
  return Object.fromEntries(["goal.mdcx", "state.mdcx", "plan.mdcx"].map((name) => {
    const path = resolve(sandbox.work, name);
    return [name, existsSync(path) ? readFileSync(path, "utf8") : null];
  }));
}

// subprocess integration cases reached 12.63s on macOS CI; 30s allows over 2x headroom
describe("approved plan persistence", { timeout: 30_000 }, () => {
  it("should save exact bytes with an immutable approval snapshot", () => withSandbox((sandbox) => {
    const result = output(save(sandbox));
    const sha256 = createHash("sha256").update(originalPlan).digest("hex");
    expect(result).toMatchObject({ status: "saved", sha256, plan_path: resolve(sandbox.work, "plan.mdcx") });
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
    expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${sha256}.txt`), "utf8")).toBe(originalPlan);
    expect(JSON.parse(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${sha256}.json`), "utf8"))).toMatchObject({ sha256 });
  }));

  it("should approve the charter and plan it saves through approval nodes bound to the receipt", () => withSandbox((sandbox) => {
    const result = output(save(sandbox));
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
            receipt: { uri: `artifacts/plan-approvals/${String(result.sha256)}.json`, hash: digest(receipt) },
          },
        },
      });
  }));

  it("should date a re-approval's nodes by the save that records them, not by the receipt it reuses", () => withSandbox((sandbox) => {
    const first = output(save(sandbox));
    const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${String(first.sha256)}.json`);
    writeFileSync(receipt, JSON.stringify({ ...JSON.parse(readFileSync(receipt, "utf8")), recorded_at: "2020-01-01T00:00:00Z" }));
    writeFileSync(sandbox.input, "# Revised plan\nDifferent delivery.\n");
    writeFileSync(sandbox.remainder, plan("Different delivery."));
    output(save(sandbox, { source: "codex:turn-revised" }));
    writeFileSync(sandbox.input, originalPlan);
    writeFileSync(sandbox.remainder, projectedRemainder);
    const started = Date.now() - 1_000; // decidedAt has whole-second precision
    output(save(sandbox, { source: "codex:turn-reapproved" }));

    const graph = loadStateGraph(resolve(sandbox.work, "../.."), "works/approved-hook/plan.mdcx");
    const { decision } = approvalOf(graph, "works/approved-hook/plan.mdcx");
    const approved = decision?.attributes.state === "approved" ? decision.attributes : undefined;

    expect(approved?.receipt?.uri).toBe(`artifacts/plan-approvals/${String(first.sha256)}.json`);
    expect(Date.parse(String(approved?.decidedAt))).toBeGreaterThanOrEqual(started);
  }));

  it("should leave the approvals unchanged when the same approval is saved again", () => withSandbox((sandbox) => {
    output(save(sandbox));
    const path = resolve(sandbox.work, "approvals.mdcx");
    const before = readFileSync(path, "utf8");
    output(save(sandbox));
    expect(readFileSync(path, "utf8")).toBe(before);
  }));

  it("should refuse to save without the state root's actors, writing nothing", () => withSandbox((sandbox) => {
    rmSync(resolve(sandbox.work, "../../actors.mdcx"));
    expectRefused(save(sandbox), /actors\.mdcx/);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
    expect(existsSync(resolve(sandbox.work, "artifacts"))).toBe(false);
  }));

  it("should leave duplicate approvals and their evidence untouched", () => withSandbox((sandbox) => {
    output(save(sandbox));
    const path = resolve(sandbox.work, "plan.mdcx");
    const before = statSync(path).mtimeMs;
    expect(output(save(sandbox))).toMatchObject({ status: "unchanged", generated_files: [] });
    expect(statSync(path).mtimeMs).toBe(before);
  }));

  it("should retain prior approved bytes when replacing the plan", () => withSandbox((sandbox) => {
    const first = output(save(sandbox));
    writeFileSync(sandbox.input, "# Revised plan\nDifferent delivery.\n");
    writeFileSync(sandbox.remainder, plan("Different delivery."));
    output(save(sandbox, { source: "codex:turn-revised" }));
    expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${first.sha256}.txt`), "utf8")).toBe(originalPlan);
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(plan("Different delivery."));
  }));

  it("should reject a foreign lease without persisting a plan", () => withSandbox((sandbox) => {
    expectRefused(save(sandbox, { token: "foreign" }), /lease/i);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it("should reject an expired owned lease", () => withSandbox((sandbox) => {
    const path = resolve(sandbox.work, "lease.json");
    const record = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...record, expires_at_epoch: 0 }));
    expectRefused(save(sandbox), /lease/i);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it("should require a network remote to locate the state root", () => withSandbox((sandbox) => {
    expect(spawnSync("git", ["-C", sandbox.root, "remote", "remove", "origin"]).status).toBe(0);
    expectRefused(save(sandbox), /workspace resolution refused.*remote_required/s);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it("should reject an empty approval source", () => withSandbox((sandbox) => {
    expectRefused(save(sandbox, { source: "" }), /source/i);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it("should refuse conflicting immutable evidence", () => withSandbox((sandbox) => {
    const sha256 = createHash("sha256").update(originalPlan).digest("hex");
    const directory = resolve(sandbox.work, "artifacts/plan-approvals");
    mkdirSync(directory, { recursive: true });
    const snapshot = resolve(directory, `${sha256}.txt`);
    writeFileSync(snapshot, "conflicting bytes");
    expectRefused(save(sandbox), /snapshot.*conflicts/i);
    expect(readFileSync(snapshot, "utf8")).toBe("conflicting bytes");
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it("should recover an interrupted receipt before returning unchanged", () => withSandbox((sandbox) => {
    const first = output(save(sandbox));
    const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${first.sha256}.json`);
    rmSync(receipt);
    expect(output(save(sandbox)).generated_files).toContain(receipt);
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({ sha256: first.sha256 });

    const graph = loadStateGraph(resolve(sandbox.work, "../.."), "works/approved-hook/plan.mdcx");

    const { decision } = approvalOf(graph, "works/approved-hook/plan.mdcx");

    expect(decision?.attributes.state === "approved" && decision.attributes.receipt?.hash).toBe(
      digest(readFileSync(receipt, "utf8")),
    );
  }));

  it("should refuse to rebuild a lost receipt whose bytes would not match the hash its nodes bind", () => withSandbox((sandbox) => {
    const first = output(save(sandbox));
    const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${first.sha256}.json`);
    const approvals = resolve(sandbox.work, "approvals.mdcx");
    const recordedAt = String((JSON.parse(readFileSync(receipt, "utf8")) as { recorded_at: string }).recorded_at);
    // a save that crashed after writing the receipt at T1 left its retry to date the nodes T2
    writeFileSync(approvals, readFileSync(approvals, "utf8").replaceAll(`decidedAt: ${recordedAt}`, "decidedAt: 2026-01-02T03:04:05Z"));
    rmSync(receipt);
    const before = readFileSync(approvals, "utf8");

    const result = save(sandbox);

    expect(result.status).not.toBe(0);
    expect(JSON.parse(String(result.stdout))).toMatchObject({ status: "error", error: expect.stringContaining(`${first.sha256}.json`) });
    expect(existsSync(receipt)).toBe(false);
    expect(readFileSync(approvals, "utf8")).toBe(before);
  }));

  it("should persist to the default tree when invoked from a linked worktree", () => withSandbox((sandbox) => {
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
  }));

  // Four real save subprocesses exceeded 5 seconds on hosted macOS; use the native integration budget.
  it("should reject a superseded approval replay but accept fresh reapproval", () => withSandbox((sandbox) => {
    output(save(sandbox, { source: "event-A" }));
    const revised = plan("Deliver B.");
    writeFileSync(sandbox.input, "# Plan B\nDeliver B.\n");
    writeFileSync(sandbox.remainder, revised);
    output(save(sandbox, { source: "event-B" }));
    writeFileSync(sandbox.input, originalPlan);
    writeFileSync(sandbox.remainder, projectedRemainder);
    expectRefused(save(sandbox, { source: "event-A" }), /stale approval event/);
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(revised);
    expect(output(save(sandbox, { source: "event-C" })).status).toBe("saved");
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
  }), 30_000);

  it("should refuse changed bytes under the same approval identity", () => withSandbox((sandbox) => {
    output(save(sandbox));
    writeFileSync(sandbox.input, "# Changed without new approval\n");
    expectRefused(save(sandbox), /approval event conflicts/);
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
  }));

  it("should resolve an interrupted publication before accepting a newer event", () => withSandbox((sandbox) => {
    const source = "codex:turn-approved";
    output(save(sandbox));
    const eventId = createHash("sha256").update(source).digest("hex");
    rmSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.published.json`));
    writeFileSync(sandbox.input, "# Newer plan\n");
    expectRefused(save(sandbox, { source: "event-newer" }), /pending approval publication/);
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
    writeFileSync(sandbox.input, originalPlan);
    expect(output(save(sandbox)).status).toBe("saved");
    expect(output(save(sandbox)).status).toBe("unchanged");
  }));

  it("should refuse a gap in publication history without replacing the plan", () => withSandbox((sandbox) => {
    output(save(sandbox));
    const eventId = createHash("sha256").update("codex:turn-approved").digest("hex");
    const directory = resolve(sandbox.work, "artifacts/plan-approvals/events");
    for (const suffix of [".json", ".published.json"]) {
      const path = resolve(directory, `${eventId}${suffix}`);
      const receipt = JSON.parse(readFileSync(path, "utf8"));
      writeFileSync(path, JSON.stringify({ ...receipt, revision: 3 }));
    }
    writeFileSync(sandbox.input, "# Plan after missing event\n");
    expectRefused(save(sandbox, { source: "event-after-gap" }), /revision history.*incomplete/);
    expect(readFileSync(resolve(sandbox.work, "plan.mdcx"), "utf8")).toBe(projectedRemainder);
  }));

  it("should refuse content fingerprints as approval event identities", () => withSandbox((sandbox) => {
    expectRefused(save(sandbox, { source: "fingerprint:codex:UserPromptSubmit:content-hash" }), /fingerprint|event identity/);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it.each([Buffer.from(""), Buffer.from([0xff])])("should reject invalid plan bytes without writes", (bytes) => withSandbox((sandbox) => {
    writeFileSync(sandbox.input, bytes);
    expectRefused(save(sandbox), /nonempty UTF-8/);
    expect(existsSync(resolve(sandbox.work, "plan.mdcx"))).toBe(false);
  }));

  it("should accept original approval text larger than the persisted Markdown budget", () => withSandbox((sandbox) => {
    const presentation = "# Approved presentation\n" + "Detailed rationale.\n".repeat(2_000);
    writeFileSync(sandbox.input, presentation);
    const result = output(save(sandbox));
    expect(canonicalBytes(sandbox)).toEqual({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder });
    expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${result.sha256}.txt`), "utf8")).toBe(presentation);
  }));

  it("should accept exactly 16384 bytes for every persisted projection", () => withSandbox((sandbox) => {
    const boundary = { "goal.mdcx": padTo(projectedGoal, 16_384), "state.mdcx": padTo(projectedState, 16_384), "plan.mdcx": padTo(projectedRemainder, 16_384) };
    writeFileSync(sandbox.goal, boundary["goal.mdcx"]);
    writeFileSync(sandbox.state, boundary["state.mdcx"]);
    writeFileSync(sandbox.remainder, boundary["plan.mdcx"]);
    output(save(sandbox));
    expect(canonicalBytes(sandbox)).toEqual(boundary);
  }));

  it.each(["goal", "state", "remainder"] as const)("should reject a %s projection the state codec refuses before any write", (projection) => withSandbox((sandbox) => {
    const before = canonicalBytes(sandbox);
    writeFileSync(sandbox[projection], "# Not a typed state document\n");
    expect(transactionOutcome(save(sandbox), 2)).toMatchObject({ status: "invalid" });
    expect(canonicalBytes(sandbox)).toEqual(before);
    expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
  }));

  it.each([
    ["a current task the plan does not define", (sandbox: Sandbox) => writeFileSync(sandbox.state, stream("Implement the hook.").replace("currentTask: task-LFE", "currentTask: task-ZZZ"))],
    ["a dependency on an unknown task", (sandbox: Sandbox) => writeFileSync(sandbox.state, stream("Implement the hook.").replace("dependsOn: [], required: true", "dependsOn: [task-ZZZ], required: true"))],
  ])("should refuse a projection set with %s before any write", (_, project) => withSandbox((sandbox) => {
    const before = canonicalBytes(sandbox);
    project(sandbox);
    expect(transactionOutcome(save(sandbox), 2)).toMatchObject({ status: "invalid" });
    expect(canonicalBytes(sandbox)).toEqual(before);
    expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
  }));

  it("should exit 6 without writing while the stream still holds legacy Markdown state", () => withSandbox((sandbox) => {
    writeFileSync(resolve(sandbox.work, "plan.md"), "# Legacy plan\n");
    const before = canonicalBytes(sandbox);
    const result = save(sandbox);
    expect(result.status).toBe(6);
    expect(JSON.parse(String(result.stdout))).toEqual({ status: "error", error: expect.stringMatching(/^migration_required: .*plan\.md/s) });
    expect(canonicalBytes(sandbox)).toEqual(before);
    expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
  }));

  it("should author the charter when the stream has none yet", () => withSandbox((sandbox) => {
    rmSync(resolve(sandbox.work, "goal.mdcx"));
    expect(output(save(sandbox)).status).toBe("saved");
    expect(canonicalBytes(sandbox)).toEqual({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder });
  }));

  it.each(["goal", "state", "remainder"] as const)("should reject oversized %s before writing any approval or canonical file", (projection) => withSandbox((sandbox) => {
    const before = canonicalBytes(sandbox);
    writeFileSync(sandbox[projection], "x".repeat(16_385));
    expectRefused(save(sandbox), /16384-byte/);
    expect(canonicalBytes(sandbox)).toEqual(before);
    expect(existsSync(resolve(sandbox.work, "artifacts/plan-approvals"))).toBe(false);
  }));

  it.each(["goal", "state", "remainder"] as const)("should reject empty or invalid UTF-8 %s without changing canonical files", (projection) => withSandbox((sandbox) => {
    const before = canonicalBytes(sandbox);
    for (const bytes of [Buffer.from(" \n"), Buffer.from([0xff])]) {
      writeFileSync(sandbox[projection], bytes);
      expectRefused(save(sandbox), /nonempty UTF-8/);
      expect(canonicalBytes(sandbox)).toEqual(before);
    }
  }));

  it("should preserve live execution progress on a completed same-event retry", () => withSandbox((sandbox) => {
    output(save(sandbox));
    writeFileSync(resolve(sandbox.work, "goal.mdcx"), charter("Goal with current workspace anchor."));
    writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Task finished."));
    const before = canonicalBytes(sandbox);
    expect(output(save(sandbox))).toMatchObject({ status: "unchanged", generated_files: [] });
    expect(canonicalBytes(sandbox)).toEqual(before);
  }));

  it("should accept a fresh approval after live execution progress", () => withSandbox((sandbox) => {
    output(save(sandbox));
    writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Task finished."));
    writeFileSync(sandbox.input, "# Revised approved delivery\n");
    writeFileSync(sandbox.state, stream("Keep the finished task and add the next task."));
    expect(output(save(sandbox, { source: "fresh-after-progress" })).status).toBe("saved");
    expect(readFileSync(resolve(sandbox.work, "state.mdcx"), "utf8")).toBe(readFileSync(sandbox.state, "utf8"));
  }));

  it("should reject an older event even when its content equals the latest approval", () => withSandbox((sandbox) => {
    output(save(sandbox, { source: "first-same-content" }));
    output(save(sandbox, { source: "latest-same-content" }));
    expectRefused(save(sandbox, { source: "first-same-content" }), /stale approval event/);
    expect(output(save(sandbox, { source: "fresh-same-content" })).status).toBe("saved");
  }));

  it.each(["goal", "state", "remainder"] as const)("should bind %s bytes to the approval event identity", (projection) => withSandbox((sandbox) => {
    output(save(sandbox));
    const before = canonicalBytes(sandbox);
    writeFileSync(sandbox[projection], { goal: charter("Changed without approval."), state: stream("Changed without approval."), remainder: plan("Changed without approval.") }[projection]);
    expectRefused(save(sandbox), /approval event conflicts/);
    expect(canonicalBytes(sandbox)).toEqual(before);
  }));

  // writes run goal.mdcx, plan.mdcx, then the work root, so each target fails after a different number of earlier writes
  it.each(["goal.mdcx", "plan.mdcx", "state.mdcx"])("should roll back a projection commit failing at %s and publish its pending event on retry", (target) => withSandbox((sandbox) => {
    const executable = interceptWrites(sandbox);
    const before = canonicalBytes(sandbox);
    const sha256 = digest(originalPlan);
    const eventId = digest("codex:turn-approved");

    expect(transactionOutcome(save(sandbox, { executable, environment: { REAL_SCRIPTS: import.meta.dirname, FAIL_AFTER_TARGET: target } }), 1)).toMatchObject({ status: "rolled_back", failed: `works/approved-hook/${target}`, unrestored: [] });

    expect(canonicalBytes(sandbox)).toEqual(before);
    // approval evidence is written before the commit and stays: an unpublished event plus its content-addressed snapshots
    const priorGoal = before["goal.mdcx"] ?? "";
    const priorState = before["state.mdcx"] ?? "";
    expect(approvalEvidence(sandbox)).toEqual([
      `${sha256}.json`,
      `${sha256}.txt`,
      `events/${eventId}.json`,
      ...[projectedGoal, priorGoal, projectedState, priorState, projectedRemainder].map((bytes) => `projections/${digest(bytes)}.txt`),
    ].sort());
    const event = JSON.parse(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.json`), "utf8"));
    expect(event).toEqual({
      work_id: "approved-hook",
      source: "codex:turn-approved",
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
  }));

  it("should refuse third-party drift during interrupted publication recovery", () => withSandbox((sandbox) => {
    const executable = interceptWrites(sandbox);
    expect(transactionOutcome(save(sandbox, { executable, environment: { REAL_SCRIPTS: import.meta.dirname, FAIL_AFTER_TARGET: "goal.mdcx" } }), 1)).toMatchObject({ status: "rolled_back" });
    writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Unrelated writer progress."));
    const before = canonicalBytes(sandbox);
    expectRefused(save(sandbox), /conflict|drift/);
    expect(canonicalBytes(sandbox)).toEqual(before);
  }));

  it.each(["input", "goal", "state", "remainder"] as const)("should freeze %s before publication writes begin", (input) => withSandbox((sandbox) => {
    const executable = interceptWrites(sandbox);
    const result = output(save(sandbox, { executable, environment: { REAL_SCRIPTS: import.meta.dirname, FREEZE_INPUT: sandbox[input] } }));
    expect(canonicalBytes(sandbox)).toEqual({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder });
    expect(readFileSync(resolve(sandbox.work, "artifacts/plan-approvals", `${result.sha256}.txt`), "utf8")).toBe(originalPlan);
    expect(readFileSync(sandbox[input], "utf8")).toBe("changed after staging\n");
  }));

  it("should refuse a symlink target without changing the external file", () => withSandbox((sandbox) => {
    const external = resolve(sandbox.root, "external.md");
    writeFileSync(external, "Unrelated content.\n");
    symlinkSync(external, resolve(sandbox.work, "plan.mdcx"));
    expect(transactionOutcome(save(sandbox), 2)).toEqual({ status: "invalid", issues: [expect.objectContaining({ code: "graph_violation", path: "works/approved-hook/plan.mdcx" })] });
    expect(readFileSync(external, "utf8")).toBe("Unrelated content.\n");
  }));


  it("should retain immutable projection evidence bound to the original approval", () => withSandbox((sandbox) => {
    const result = output(save(sandbox));
    const eventId = createHash("sha256").update("codex:turn-approved").digest("hex");
    const directory = resolve(sandbox.work, "artifacts/plan-approvals");
    const event = JSON.parse(readFileSync(resolve(directory, "events", `${eventId}.json`), "utf8"));
    expect(event.sha256).toBe(result.sha256);
    for (const [name, bytes] of Object.entries({ "goal.mdcx": projectedGoal, "state.mdcx": projectedState, "plan.mdcx": projectedRemainder })) {
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      expect(event.projections[name]).toMatchObject({ sha256 });
      expect(readFileSync(resolve(directory, "projections", `${sha256}.txt`), "utf8")).toBe(bytes);
    }
    expect(JSON.parse(readFileSync(resolve(directory, "events", `${eventId}.published.json`), "utf8"))).toEqual(event);
  }));

  it("should refuse a publication receipt that conflicts with its event", () => withSandbox((sandbox) => {
    output(save(sandbox));
    const eventId = createHash("sha256").update("codex:turn-approved").digest("hex");
    const path = resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.published.json`);
    const receipt = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...receipt, revision: 2 }));
    const before = canonicalBytes(sandbox);
    expectRefused(save(sandbox), /publication receipt/);
    expect(canonicalBytes(sandbox)).toEqual(before);
  }));

  it("should refuse missing event history behind a completed publication", () => withSandbox((sandbox) => {
    output(save(sandbox));
    const eventId = createHash("sha256").update("codex:turn-approved").digest("hex");
    rmSync(resolve(sandbox.work, "artifacts/plan-approvals/events", `${eventId}.json`));
    const before = canonicalBytes(sandbox);
    expectRefused(save(sandbox), /receipt has no event/);
    expect(canonicalBytes(sandbox)).toEqual(before);
  }));

  it("should refuse corrupt immutable projection evidence without rewriting live state", () => withSandbox((sandbox) => {
    output(save(sandbox));
    const sha256 = createHash("sha256").update(projectedState).digest("hex");
    writeFileSync(resolve(sandbox.work, "artifacts/plan-approvals/projections", `${sha256}.txt`), "Corrupt snapshot.\n");
    const before = canonicalBytes(sandbox);
    expectRefused(save(sandbox), /snapshot.*conflict|evidence.*conflict/);
    expect(canonicalBytes(sandbox)).toEqual(before);
  }));


  it("should retain the earliest approval source when recovering a receipt after reapproval", () => withSandbox((sandbox) => {
    const first = output(save(sandbox, { source: "original-submission" }));
    output(save(sandbox, { source: "reapproved-submission" }));
    const receipt = resolve(sandbox.work, "artifacts/plan-approvals", `${first.sha256}.json`);
    rmSync(receipt);
    output(save(sandbox, { source: "reapproved-submission" }));
    expect(JSON.parse(readFileSync(receipt, "utf8"))).toMatchObject({ source: "original-submission", sha256: first.sha256 });
  }));

});
