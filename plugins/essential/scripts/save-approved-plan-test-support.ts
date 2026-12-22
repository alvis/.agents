// sandboxes for the save-approved-plan specs: a pristine stream holding the lease and the same stream after one default save are each built once per vitest run, then copied per test, because one successful save costs several seconds of subprocess work.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { expect, onTestFinished } from "vitest";

import { copyTemplate, preparedTemplate } from "#fixture-template";
import { example } from "./state-codec/test-support.ts";

export interface Sandbox {
  readonly root: string;
  readonly env: { readonly HOME: string; readonly BUN_INSTALL_CACHE_DIR: string };
  readonly work: string;
  readonly input: string;
  readonly goal: string;
  readonly state: string;
  readonly remainder: string;
  readonly token: string;
}

export type SaveResult = ReturnType<typeof spawnSync>;

// Full saves run state-write for each artifact and reached 33 s with eight CI workers. Match the one-minute budget of the save-approved-plan specs.
export const fullSave = { timeout: 60_000 };

const scripts = import.meta.dirname;
const saver = resolve(scripts, "save-approved-plan");
const lease = resolve(scripts, "state-lease");

/** a codec-valid charter of the approved-hook stream, distinguished by its goal */
export function charter(goal: string): string {
  return example("charter").replaceAll("atlas-billing", "approved-hook").replace("Describe every state document as typed MDCX.", goal);
}

/** a codec-valid stream root of the approved-hook stream, distinguished by its next action */
export function stream(nextAction: string): string {
  return example("stream").replaceAll("atlas-billing", "approved-hook").replace("nextAction: Publish the contract pull request.", `nextAction: ${nextAction}`);
}

/** a codec-valid plan remainder of the approved-hook stream, distinguished by its direction */
export function plan(direction: string): string {
  return example("plan").replaceAll("atlas-billing", "approved-hook").replace("Fixtures then tests then the design note.", direction);
}

/** pads a document with trailing prose to an exact UTF-8 byte length */
export function padTo(source: string, bytes: number): string {
  return `${source}\n${"x".repeat(bytes - Buffer.byteLength(source) - 2)}\n`;
}

export const projectedGoal = charter("Deliver the requested hook.");
export const projectedState = stream("Implement the hook.");
export const projectedRemainder = plan("Implement and verify the hook.");
export const originalPlan = "# Approved plan\n\nDeliver the requested hook.\n";
/** a projection the state codec refuses, so the save returns it for repair */
export const untypedProjection = "# Not a typed state document\n";
export const defaultSource = "codex:turn-approved";

/** sha256 of UTF-8 text, as approval evidence names it */
export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** the sandbox paths rooted at one directory */
function sandboxAt(root: string): Sandbox {
  const home = resolve(root, "home");

  return {
    root,
    // Keep state private to this copy while the codec reuses the runner’s versioned imports.
    env: { HOME: home, BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? join(homedir(), ".bun", "install", "cache") },
    work: resolve(home, ".agents/states/github.com/test/repo/works/approved-hook"),
    input: resolve(root, "input.md"),
    goal: resolve(root, "goal-input.md"),
    state: resolve(root, "state-input.md"),
    remainder: resolve(root, "remainder-input.md"),
    token: existsSync(resolve(root, "token")) ? readFileSync(resolve(root, "token"), "utf8") : "",
  };
}

/** a git checkout with a network remote whose home state root holds the approved-hook stream under a pm lease */
function buildPristine(root: string): void {
  expect(spawnSync("git", ["init", "--quiet", root]).status).toBe(0);
  expect(spawnSync("git", ["-C", root, "remote", "add", "origin", "git@github.com:Test/Repo.git"]).status).toBe(0);
  // state lives under HOME, so each sandbox gets its own and never touches the real one
  const sandbox = sandboxAt(root);
  mkdirSync(resolve(sandbox.work, "decisions"), { recursive: true });
  // the stream's completion links this decision, so the graph check needs it on disk
  writeFileSync(resolve(sandbox.work, "decisions/zod-only.mdcx"), example("decision").replaceAll("atlas-billing", "approved-hook"));
  // approval nodes name their approver in the state root's actors
  writeFileSync(resolve(sandbox.work, "../../actors.mdcx"), example("actors"));
  writeFileSync(resolve(sandbox.work, "goal.mdcx"), charter("Approved hook."));
  writeFileSync(resolve(sandbox.work, "state.mdcx"), stream("Plan the hook."));
  writeFileSync(sandbox.input, originalPlan);
  writeFileSync(sandbox.goal, projectedGoal);
  writeFileSync(sandbox.state, projectedState);
  writeFileSync(sandbox.remainder, projectedRemainder);
  const acquired = spawnSync("bash", [lease, "acquire", "--work-dir", sandbox.work, "--capability", "pm", "--session", "approval-test"], { encoding: "utf8" });
  expect(acquired.status, acquired.stderr).toBe(0);
  writeFileSync(resolve(root, "token"), (JSON.parse(acquired.stdout) as { token: string }).token);
}

const pristineKey = "save-approved-plan-pristine";
const rootPlaceholder = "<sandbox-root>";

/** the run's shared stream after one default save, with that save's output kept beside it */
function savedTemplate(): string {
  return preparedTemplate("save-approved-plan-saved", (directory) => {
    const copied = spawnSync("cp", ["-RPp", `${preparedTemplate(pristineKey, buildPristine)}/.`, directory], { encoding: "utf8" });
    expect(copied.status, copied.stderr).toBe(0);
    const result = save(sandboxAt(directory));
    output(result);
    // the build runs in a staging directory renamed afterwards, so the output keeps its paths relative to the sandbox root
    writeFileSync(resolve(directory, "first-save.json"), String(result.stdout).replaceAll(directory, rootPlaceholder));
  });
}

/** copies a template for the current test, renewing its lease so a long run cannot expire it */
function copySandbox(template: string): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "save-approved-plan-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  copyTemplate(template, root);
  const sandbox = sandboxAt(root);
  const path = resolve(sandbox.work, "lease.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), expires_at_epoch: Math.floor(Date.now() / 1_000) + 1_800 }));

  return sandbox;
}

/** a test-owned stream that has never been saved */
export function pristineSandbox(): Sandbox {
  return copySandbox(preparedTemplate(pristineKey, buildPristine));
}

/** a test-owned stream already saved once with the default inputs and source */
export function savedSandbox(): Sandbox {
  return copySandbox(savedTemplate());
}

/** the shared first default save, read-only: its sandbox and its output */
export function firstSave(): { readonly sandbox: Sandbox; readonly result: Record<string, unknown> } {
  const template = savedTemplate();

  return { sandbox: sandboxAt(template), result: JSON.parse(readFileSync(resolve(template, "first-save.json"), "utf8").replaceAll(rootPlaceholder, template)) as Record<string, unknown> };
}

export function save(sandbox: Sandbox, overrides: { readonly token?: string; readonly source?: string; readonly cwd?: string; readonly executable?: string; readonly environment?: NodeJS.ProcessEnv; readonly repair?: string; readonly recordOnly?: true } = {}): SaveResult {
  const projections = overrides.recordOnly ? ["--record-only"] : ["--goal-file", sandbox.goal, "--state-file", sandbox.state, "--remainder-file", sandbox.remainder];
  const repair = overrides.repair === undefined ? [] : ["--repair-file", overrides.repair];
  const result = spawnSync(overrides.executable ?? saver, ["--work-id", "approved-hook", "--token", overrides.token ?? sandbox.token, "--plan-file", sandbox.input, ...projections, ...repair, "--source", overrides.source ?? defaultSource], { cwd: overrides.cwd ?? sandbox.root, env: { ...process.env, ...sandbox.env, ...overrides.environment }, encoding: "utf8" });
  expect(result.error).toBeUndefined();

  return result;
}

export function output(result: SaveResult): Record<string, unknown> {
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`).toBe(0);

  return JSON.parse(String(result.stdout)) as Record<string, unknown>;
}

export function expectRefused(result: SaveResult, reason: RegExp): void {
  expect(result.status).not.toBe(0);
  expect(JSON.parse(String(result.stdout))).toEqual({ status: "error", error: expect.stringMatching(reason) });
}

/** asserts the save recorded the approval but returned its projections for repair, and returns that result */
export function needsRepair(result: SaveResult): { readonly status: "needs_repair"; readonly sha256: string; readonly findings: readonly string[]; readonly warnings?: readonly string[] } {
  expect(result.status, String(result.stdout)).toBe(3);
  const parsed = JSON.parse(String(result.stdout)) as { status: "needs_repair"; sha256: string; findings: string[]; warnings?: string[] };
  expect(parsed.status).toBe("needs_repair");

  return parsed;
}

/** asserts a refusal by exit code and returns the projection transaction's JSON outcome */
export function transactionOutcome(result: SaveResult, exitCode: number): Record<string, unknown> {
  expect(result.status, String(result.stdout)).toBe(exitCode);
  const refusal = JSON.parse(String(result.stdout)) as { status: string; transaction: Record<string, unknown> };
  expect(refusal.status).toBe("error");

  return refusal.transaction;
}

/** every file under the approval evidence directory, relative to it and sorted */
export function approvalEvidence(sandbox: Sandbox): string[] {
  const directory = resolve(sandbox.work, "artifacts/plan-approvals");

  return readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(directory, resolve(entry.parentPath, entry.name))).sort();
}

export function canonicalBytes(sandbox: Sandbox): Record<string, string | null> {
  return Object.fromEntries(["goal.mdcx", "state.mdcx", "plan.mdcx"].map((name) => {
    const path = resolve(sandbox.work, name);

    return [name, existsSync(path) ? readFileSync(path, "utf8") : null];
  }));
}

/**
 * copies the saver beside a writer that, after each real write, overwrites every FREEZE_INPUTS path (newline-separated) and fails once after its first write to FAIL_AFTER_TARGET; artifacts reach it as the `state-write` command, documents in the transaction's process
 * @param sandbox the sandbox receiving the intercepting scripts
 * @returns the intercepting saver's path; run it with REAL_SCRIPTS set to the real scripts directory
 */
export function interceptWrites(sandbox: Sandbox): string {
  const directory = resolve(sandbox.root, "intercepted-scripts");
  mkdirSync(directory);
  const executable = resolve(directory, "save-approved-plan");
  copyFileSync(saver, executable);
  copyFileSync(resolve(scripts, "document-limit.json"), resolve(directory, "document-limit.json"));
  for (const command of ["resolve-state-workspace", "state-lease", "state-approvals.ts"]) {
    const path = resolve(directory, command);
    writeFileSync(path, `#!/usr/bin/env bash
exec "$REAL_SCRIPTS/${command}" "$@"
`);
    chmodSync(path, 0o755);
  }
  // the transaction imports its writer, so a copy bound to the other real modules reaches an intercepting one
  const transaction = resolve(directory, "state-transaction.ts");
  const real = (module: string): string => JSON.stringify(resolve(scripts, module));
  writeFileSync(
    transaction,
    readFileSync(resolve(scripts, "state-transaction.ts"), "utf8").replaceAll('"./state-codec.ts"', real("state-codec.ts")).replaceAll('"./state-checkpoint.ts"', real("state-checkpoint.ts")).replaceAll('"./state-tools/lease-write.ts"', '"./intercepted-writer.ts"'),
  );
  chmodSync(transaction, 0o755);
  writeFileSync(resolve(directory, "intercepted-writer.ts"), `import { existsSync, writeFileSync } from "node:fs";

import { LeaseWriter as RealWriter } from ${real("state-tools/lease-write.ts")};

export class LeaseWriter extends RealWriter {
  write(...args: Parameters<RealWriter["write"]>): ReturnType<RealWriter["write"]> {
    const result = super.write(...args);
    const flag = import.meta.filename + ".failed";

    for (const path of (process.env.FREEZE_INPUTS ?? "").split("\\n").filter(Boolean)) writeFileSync(path, "changed after staging\\n");

    // the first write to the target replaces it, then fails as a failed checkpoint record would; its restore then succeeds
    if (args[0].path === process.env.FAIL_AFTER_TARGET && !existsSync(flag)) {
      writeFileSync(flag, "");

      throw new Error("the checkpoint record failed");
    }

    return result;
  }
}
`);
  const writer = resolve(directory, "state-write");
  writeFileSync(writer, `#!/usr/bin/env bash
set -euo pipefail
"$REAL_SCRIPTS/state-write" "$@"
while IFS= read -r path; do
  [[ -z "$path" ]] || printf 'changed after staging\\n' > "$path"
done <<<"\${FREEZE_INPUTS:-}"
`);
  chmodSync(writer, 0o755);

  return executable;
}
