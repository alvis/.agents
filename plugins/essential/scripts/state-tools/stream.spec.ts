import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { symlinkSync, appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { daysAgo, StateRoot, stream } from "../../skills/doctor/scripts/test-support.ts";
import { fullSave, pristineSandbox } from "../save-approved-plan-test-support.ts";
import { decodeDocument } from "../state-codec.ts";
import { createStateTree, example, WORK } from "../state-codec/test-support.ts";
import { stateWriter } from "../state-transaction.ts";
import { approvedPlan } from "./plan-projection-test-support.ts";
import { newStreamSession, PLAN_PREVIEW_HINT, stateStream, updateUnderLease } from "./stream.ts";

import type { StateTree } from "../state-codec/test-support.ts";
import type { StreamDeps, StreamInput, StreamSession } from "./stream.ts";
import type { LeaseGrant } from "./update.ts";

const NOW = new Date("2026-12-14T10:00:00Z");
const LATER = new Date("2026-12-14T12:00:00Z");

/** a token-shaped string: the lease token is 32 hex characters */
const TOKEN_SHAPE = /\b[0-9a-f]{32}\b/;

/**
 * a session on a root
 * @param root the state root
 * @param runtime the runtime session id
 * @param options the role and the clock
 * @returns the session
 */
function sessionOn(root: string, runtime: string, options: { readonly role?: "main" | "subagent"; readonly now?: Date } = {}): StreamSession {
  const caller = options.role === "subagent" ? ({ role: "subagent", agent: "tech-lead" } as const) : ({ role: "main" } as const);

  return newStreamSession(root, { runtime, caller, clock: () => options.now ?? NOW });
}

/**
 * a session on the real clock, for the paths that write under the lease, which the writer judges by the system clock
 * @param root the state root
 * @param runtime the runtime session id
 * @returns the session
 */
function liveOn(root: string, runtime: string): StreamSession {
  return newStreamSession(root, { runtime, caller: { role: "main" } });
}

/**
 * writes the record the approval hook leaves for a source
 * @param directory the records directory
 * @param source the approval source
 * @param plan the plan the record binds, or undefined for a record that binds the source only
 */
function recordApproval(directory: string, source: string, plan: string | undefined, session = "session-a"): void {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  writeFileSync(join(directory, `${sha(source)}.json`), JSON.stringify({ source, plan_sha256: plan === undefined ? null : sha(plan), session, event: "PostToolUse" }), { mode: 0o600 });
}

/** what a lease line reads on the real clock */
const LEASE_LINE = /lease held until \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/;

/**
 * reads a stream's lease file
 * @param root the state root
 * @param workId the stream
 * @returns the parsed record, or undefined when absent
 */
function leaseOf(root: string, workId = WORK): Record<string, unknown> | undefined {
  const path = join(root, "works", workId, "lease.json");

  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : undefined;
}

/**
 * makes a stream's lease one that a server of its session left behind: its process is gone
 * @param root the state root
 * @param heartbeatAge how long ago that server last renewed it, in seconds
 * @returns the lease file as left
 */
function orphan(root: string, heartbeatAge: number): string {
  const path = join(root, "works", WORK, "lease.json");
  const dead = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  const left = JSON.stringify({ ...leaseOf(root), server_pid: dead, host: hostname(), heartbeat_epoch: Math.floor(Date.now() / 1000) - heartbeatAge });

  writeFileSync(path, left);

  return left;
}

describe("fn:stateStream lease", () => {
  it("should hold the lease for the session without printing the token", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    const result = stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(result.status).toBe("ok");
    expect(result.text).toBe("ok · lease held until 2026-12-14T10:30:00Z");
    expect(result.text).not.toMatch(TOKEN_SHAPE);
    expect(leaseOf(tree.root)).toMatchObject({ owner_session: "session-a", owner_capability: "essential:state-stream", work_id: WORK });
    expect(JSON.stringify(leaseOf(tree.root))).toMatch(/token_sha256/);
    expect(JSON.stringify(session)).not.toMatch(TOKEN_SHAPE);
  });

  it("should renew the lease it holds and release it", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    const later = sessionOn(tree.root, "session-a", { now: new Date("2026-12-14T10:10:00Z") });

    expect(stateStream(session, { action: "lease", stream: WORK, op: "renew" }).text).toBe("ok · renewed · lease held until 2026-12-14T10:30:00Z");
    expect(stateStream(session, { action: "lease", stream: WORK, op: "release" }).text).toBe(`ok · released the lease on ${WORK}`);
    expect(leaseOf(tree.root)).toBeUndefined();
    expect(stateStream(later, { action: "lease", stream: WORK, op: "release" }).text).toBe(`ok · no lease to release on ${WORK}`);
  });

  it("should refuse another session's live lease and never take it over", () => {
    const tree = createStateTree();
    const holder = sessionOn(tree.root, "session-a");
    const other = sessionOn(tree.root, "session-b");

    stateStream(holder, { action: "lease", stream: WORK, op: "ensure" });

    const before = readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8");

    for (const op of ["ensure", "renew", "release"]) {
      const result = stateStream(other, { action: "lease", stream: WORK, op });

      expect(result.status).toBe("lease_lost");
      expect(result.text).toContain(`${WORK} is held by session session-a until 2026-12-14T10:30:00Z`);
      expect(result.text).toContain("never write under it");
      expect(result.text).not.toMatch(TOKEN_SHAPE);
    }

    expect(readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8")).toBe(before);
    expect(stateStream(other, { action: "lease", stream: WORK, op: "renew" }).status).toBe("lease_lost");
  });

  it("should revive its own expired lease and refuse another session's expired one", () => {
    const tree = createStateTree();
    let current = NOW;
    const holder = newStreamSession(tree.root, { runtime: "session-a", caller: { role: "main" }, clock: () => current });

    stateStream(holder, { action: "lease", stream: WORK, op: "ensure" });
    current = LATER;

    const stranger = sessionOn(tree.root, "session-b", { now: LATER });
    const expired = stateStream(stranger, { action: "lease", stream: WORK, op: "ensure" });

    expect(expired.status).toBe("lease_lost");
    expect(expired.text).toContain("(expired)");
    expect(expired.text).toContain("takeover: true");
    expect(stateStream(stranger, { action: "lease", stream: WORK, op: "renew" }).status).toBe("lease_lost");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");

    // a restarted server holds no token, so it cannot revive what it no longer holds
    const restarted = sessionOn(tree.root, "session-a", { now: LATER });

    expect(stateStream(restarted, { action: "lease", stream: WORK, op: "ensure" }).text).toContain("no longer holds its token");

    // the session that kept its token revives its own lapsed lease, by ensure or renew
    expect(stateStream(holder, { action: "lease", stream: WORK, op: "ensure" }).text).toBe("ok · lease held until 2026-12-14T12:30:00Z");
    expect(leaseOf(tree.root)?.acquired_at).toBe("2026-12-14T10:00:00Z");
  });

  it("should tell the engine a lapsed or foreign lease is lost and a held one is not", () => {
    const tree = createStateTree();
    let current = NOW;
    const holder = newStreamSession(tree.root, { runtime: "session-a", caller: { role: "main" }, clock: () => current });
    const access = holder.leases.access((workId) => join(tree.root, "works", workId));

    expect(access.status(WORK)).toEqual({ status: "lost", detail: `${WORK} has no lease` });

    stateStream(holder, { action: "lease", stream: WORK, op: "ensure" });

    expect(access.status(WORK)).toMatchObject({ status: "held", remainingMs: 1_800_000 });

    current = LATER;

    expect(access.status(WORK)).toEqual({ status: "lost", detail: `${WORK}'s lease expired at 2026-12-14T10:30:00Z` });
    expect(access.renew(WORK)).toEqual({ status: "lost", detail: `${WORK}'s lease expired at 2026-12-14T10:30:00Z` });
    expect(stateStream(holder, { action: "lease", stream: WORK, op: "ensure" }).status).toBe("ok");
    expect(access.renew(WORK).status).toBe("held");
    expect(sessionOn(tree.root, "session-b", { now: LATER }).leases.access((workId) => join(tree.root, "works", workId)).status(WORK).status).toBe("lost");
  });

  it("should report a lease it can no longer renew, and a free stream, with the step to take", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    expect(stateStream(session, { action: "lease", stream: WORK, op: "renew" }).text).toBe(`lease_lost · ${WORK} has no lease; send lease with op ensure to take it`);
    expect(stateStream(session, { action: "lease", stream: WORK }).status).toBe("ok");
  });

  it("should refuse a work directory that is a symlink", () => {
    const tree = createStateTree();

    spawnSync("ln", ["-s", join(tree.root, "works", WORK), join(tree.root, "works", "linked-stream")]);

    expect(stateStream(sessionOn(tree.root, "session-a"), { action: "lease", stream: "linked-stream", op: "ensure" }).text).toContain("must not be a symlink");
  });

  it("should refuse an unknown op and a stream that does not exist", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    expect(stateStream(session, { action: "lease", stream: WORK, op: "steal" }).status).toBe("refused");
    expect(stateStream(session, { action: "lease", stream: "no-such", op: "ensure" }).status).toBe("not_found");
    expect(stateStream(session, { action: "lease", op: "ensure" }).text).toBe("refused · pass stream: the Work ID, or open a stream first");
    expect(stateStream(session, { action: "lease", stream: "Bad_Id", op: "ensure" }).status).toBe("refused");
  });

  it("should refuse a lease path that is a symlink", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    spawnSync("ln", ["-s", "/etc/hosts", join(tree.root, "works", WORK, "lease.json")]);

    expect(stateStream(session, { action: "lease", stream: WORK, op: "ensure" }).status).toBe("failed");
  });

  it("should refuse a corrupt lease file", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/lease.json`, "{not json");

    const result = stateStream(sessionOn(tree.root, "session-a"), { action: "lease", stream: WORK, op: "ensure" });

    expect(result.status).toBe("failed");
    expect(result.text).toContain("unreadable");
  });
});

describe("fn:stateStream takeover", () => {
  /** a stream whose lease session-a took at NOW and left to expire */
  function expiredHolder() {
    const tree = createStateTree();

    stateStream(sessionOn(tree.root, "session-a"), { action: "lease", stream: WORK, op: "ensure" });

    return tree;
  }

  it("should tell resume to resend with takeover and name the holder when the lease has expired", () => {
    const tree = expiredHolder();
    const result = stateStream(sessionOn(tree.root, "session-b", { now: LATER }), { action: "resume", stream: WORK });

    expect(result.status).toBe("lease_lost");
    expect(result.text).toContain("held by session session-a until 2026-12-14T10:30:00Z (expired)");
    expect(result.text).toContain("takeover: true");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
  });

  it("should take an expired lease on request and journal the lease event", () => {
    const tree = expiredHolder();
    const session = liveOn(tree.root, "session-b");
    const stale = JSON.parse(readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8")) as Record<string, unknown>;

    writeFileSync(join(tree.root, "works", WORK, "lease.json"), JSON.stringify({ ...stale, expires_at_epoch: 1 }));

    const result = stateStream(session, { action: "resume", stream: WORK, takeover: true });

    expect(result.status).toBe("ok");
    expect(result.text).toContain("took over the expired lease of session session-a");
    expect(result.text).toMatch(/journal appended event-\d+-\d+/);
    expect(result.text).not.toMatch(TOKEN_SHAPE);
    expect(leaseOf(tree.root)?.owner_session).toBe("session-b");
    expect(readFileSync(join(tree.root, "works", WORK, "state/journal.mdcx"), "utf8")).toMatch(/eventType: lease/);
    expect(existsSync(join(tree.root, "works", WORK, ".lease.takeover"))).toBe(false);
  });

  it("should refuse takeover while the holder's lease is live, for every action that takes it", () => {
    const tree = expiredHolder();
    const before = readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8");
    const other = sessionOn(tree.root, "session-b", { now: NOW });

    for (const action of ["open", "resume", "lease"] as const) {
      const result = stateStream(other, { action, stream: WORK, takeover: true });

      expect(result.status).toBe("lease_lost");
      expect(result.text).toContain("takeover is allowed only when the holder's lease has expired");
    }

    expect(readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8")).toBe(before);
  });

  it("should never let renew or release take a lease, takeover flag or not", () => {
    const tree = expiredHolder();
    const stranger = sessionOn(tree.root, "session-b", { now: LATER });

    expect(stateStream(stranger, { action: "lease", stream: WORK, op: "renew" }).status).toBe("lease_lost");
    expect(stateStream(stranger, { action: "lease", stream: WORK, op: "renew", takeover: true }).status).toBe("refused");
    expect(stateStream(stranger, { action: "lease", stream: WORK, op: "release", takeover: true }).status).toBe("refused");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
  });
});

describe("fn:stateStream roles", () => {
  it("should refuse every write action to a subagent session and still let it read", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "sub-1", { role: "subagent" });
    const actions: StreamInput["action"][] = ["open", "resume", "lease", "approve-plan", "checkpoint", "handover", "submit", "complete", "reopen", "publish", "park", "unpark", "archive"];

    for (const action of actions) {
      const result = stateStream(session, { action, stream: WORK });

      expect(result.status).toBe("refused");
      expect(result.text).toContain("only the main agent's session may do");
    }

    expect(stateStream(session, { action: "status", stream: WORK }).status).toBe("ok");
    expect(stateStream(session, { action: "check", stream: WORK }).status).toBe("ok");
    expect(leaseOf(tree.root)).toBeUndefined();
  });
});

/** these specs run `state-write` and the approval helper as processes, which a loaded full run slows past the default timeout */
describe("fn:stateStream open", { timeout: 30_000 }, () => {
  it("should bootstrap a new stream, hold its lease, and make it the session's default", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    const result = stateStream(session, { action: "open", stream: "fresh-stream" });

    expect(result.status).toBe("ok");
    expect(result.text.split("\n")[0]).toMatch(/^ok · opened fresh-stream · lease held until /);
    expect(result.text).toContain("wrote works/fresh-stream/state.mdcx");
    expect(result.text).toContain("wrote works/fresh-stream/state/journal.mdcx");
    expect(existsSync(join(tree.root, "works", "fresh-stream", "state.mdcx"))).toBe(true);
    expect(session.open).toBe("fresh-stream");
    expect(stateStream(session, { action: "lease", op: "renew" }).status).toBe("ok");
    expect(leaseOf(tree.root, "fresh-stream")?.owner_session).toBe("session-a");
  });

  it("should select an existing stream without rewriting it", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");
    const before = tree.read(`works/${WORK}/state.mdcx`);

    const result = stateStream(session, { action: "open", stream: WORK });

    expect(result.text).toBe(`ok · selected ${WORK} · lease held until 2026-12-14T10:30:00Z`);
    expect(tree.read(`works/${WORK}/state.mdcx`)).toBe(before);
    expect(session.open).toBe(WORK);
  });

  it("should refuse a stream another session holds, and an archived Work ID", () => {
    const tree = createStateTree();

    stateStream(sessionOn(tree.root, "session-a"), { action: "open", stream: WORK });
    mkdirSync(join(tree.root, "archive", "old-stream"), { recursive: true });

    const taken = stateStream(sessionOn(tree.root, "session-b"), { action: "open", stream: WORK });

    expect(taken.status).toBe("lease_lost");
    expect(stateStream(sessionOn(tree.root, "session-b"), { action: "open", stream: "old-stream" }).text).toContain("never reused");
  });
});

describe("fn:stateStream resume and status", () => {
  it("should take the lease and answer the brief, journal tail, runnable tasks, and open findings in one reply", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    const result = stateStream(session, { action: "resume", stream: WORK });

    expect(result.status).toBe("ok");
    expect(result.text.split("\n")[0]).toBe(`resumed ${WORK} · lease held until 2026-12-14T10:30:00Z`);
    expect(result.text).toContain("## 1");
    expect(result.text).toContain("## 2");
    expect(result.text).toContain("## 3");
    expect(result.text).not.toContain("## 4");
    expect(result.text).not.toMatch(TOKEN_SHAPE);
    expect(result.text.length).toBeLessThanOrEqual(24_200);
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
    expect(session.open).toBe(WORK);
  });

  it("should refuse a stream another session holds and say who", () => {
    const tree = createStateTree();

    stateStream(sessionOn(tree.root, "session-a"), { action: "resume", stream: WORK });

    const result = stateStream(sessionOn(tree.root, "session-b"), { action: "resume", stream: WORK });

    expect(result.status).toBe("lease_lost");
    expect(result.text).toContain("held by session session-a until 2026-12-14T10:30:00Z");
  });

  it("should answer a legacy Markdown stream the way the reads do, and still hold the lease", () => {
    const tree = createStateTree();

    tree.write("works/legacy-one/state.md", "# Work state\n\n- Phase: working\n");

    const result = stateStream(sessionOn(tree.root, "session-a"), { action: "resume", stream: "legacy-one" });

    expect(result.text).toContain("resumed legacy-one");
    expect(result.text.toLowerCase()).toContain("legacy");
    expect(leaseOf(tree.root, "legacy-one")?.owner_session).toBe("session-a");
  });

  it("should answer status like resume without taking a lease", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    const result = stateStream(session, { action: "status", stream: WORK });

    expect(result.status).toBe("ok");
    expect(result.text.split("\n")[0]).toBe(`status ${WORK} · no lease`);
    expect(result.text).toContain("## 1");
    expect(leaseOf(tree.root)).toBeUndefined();
    expect(session.open).toBeUndefined();

    stateStream(sessionOn(tree.root, "session-b"), { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "status", stream: WORK }).text.split("\n")[0]).toBe(`status ${WORK} · lease held by session session-b until 2026-12-14T10:30:00Z`);
    expect(leaseOf(tree.root)?.owner_session).toBe("session-b");
  });
});

/** these specs run `state-write` and the approval helper as processes, which a loaded full run slows past the default timeout */
describe("fn:stateStream approve-plan", { timeout: 30_000 }, () => {
  /**
   * a sandbox stream whose lease this session takes in place of the fixture's
   * @returns the session, the sandbox, and the helper's environment
   */
  function approval() {
    const sandbox = pristineSandbox();
    const root = join(sandbox.work, "../..");

    rmSync(join(sandbox.work, "lease.json"));

    const session = liveOn(root, "session-a");
    const approvals = mkdtempSync(join(tmpdir(), "approval-records-"));

    recordApproval(approvals, "codex:turn-approved", approvedPlan());

    return { sandbox, root, session, approvals, deps: { approvals, helper: { cwd: sandbox.root, env: sandbox.env } } };
  }

  /** points the stream at a current task no plan defines, which the projections carry and the state transaction refuses */
  function unknownCurrentTask(sandbox: { readonly work: string }): void {
    const path = join(sandbox.work, "state.mdcx");

    writeFileSync(path, readFileSync(path, "utf8").replace("currentTask: task-LFE", "currentTask: task-ZZZ"));
  }

  const input = (extra: Partial<StreamInput> = {}): StreamInput => ({ action: "approve-plan", stream: "approved-hook", plan: approvedPlan(), source: "codex:turn-approved", ...extra });

  /** the sandbox's journal, which the approval event is appended to */
  function withJournal(sandbox: { readonly work: string }): string {
    mkdirSync(join(sandbox.work, "state"), { recursive: true });
    writeFileSync(join(sandbox.work, "state/journal.mdcx"), example("journal").replaceAll("atlas-billing", "approved-hook"));

    return join(sandbox.work, "state/journal.mdcx");
  }

  it("should validate inline projections without a lease, file access by plan path or spending approval", () => {
    const { sandbox, root, session, deps } = approval();
    withJournal(sandbox);
    const check = { action: "check-plan", stream: "approved-hook", plan: approvedPlan() } as const;
    const before = readFileSync(join(sandbox.work, "state.mdcx"));
    expect(stateStream(session, check, deps)).toMatchObject({ status: "ok" });
    expect(stateStream(session, { ...check, plan: join(sandbox.work, "state.mdcx") }, deps).status).toBe("refused");
    expect(stateStream(sessionOn(root, "sub", { role: "subagent" }), check, deps).status).toBe("refused");
    expect(leaseOf(root, "approved-hook")).toBeUndefined();
    expect(readFileSync(join(sandbox.work, "state.mdcx"))).toEqual(before);
    expect((JSON.parse(readFileSync(join(deps.approvals, `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`), "utf8")) as { work_id?: string }).work_id).toBeUndefined();
    expect(existsSync(join(sandbox.work, "artifacts"))).toBe(false);
  });

  it("should preview only digest-verified snapshots inside the stream", () => {
    const { sandbox, session, deps } = approval();
    withJournal(sandbox);
    const plan = approvedPlan();
    const ref = "artifacts/plan-approvals/" + createHash("sha256").update(plan).digest("hex") + ".txt";
    const check = () => stateStream(session, { action: "check-plan", stream: "approved-hook", plan: ref }, deps);
    mkdirSync(join(sandbox.work, "artifacts/plan-approvals"), { recursive: true });
    const file = join(sandbox.work, ref);
    writeFileSync(file, plan);
    expect(check().status).toBe("ok");
    const refusal = { status: "refused", text: "refused · " + PLAN_PREVIEW_HINT };
    writeFileSync(file, plan + "changed");
    expect(check()).toMatchObject(refusal);
    rmSync(file);
    expect(check()).toMatchObject(refusal);
    writeFileSync(join(sandbox.root, "outside"), plan);
    symlinkSync(join(sandbox.root, "outside"), file);
    expect(check()).toMatchObject(refusal);
  });

  it("should validate oversized projections in one preview, warning on each", () => {
    const { session, deps } = approval();
    const padding = "x".repeat(16_384);
    const plan = approvedPlan().replace("Ship the approved", padding + " Ship the approved") + padding;
    const result = stateStream(session, { action: "check-plan", stream: "approved-hook", plan }, deps);
    expect(result.status).toBe("ok");
    expect(result.text).toMatch(/^warning · goal\.mdcx /m);
    expect(result.text).toMatch(/^warning · plan\.mdcx /m);
  });

  it("should refuse a preview whose oversized projections also fail their checks, warning on the size", () => {
    const { sandbox, session, deps } = approval();
    const padding = "x".repeat(16_384);
    unknownCurrentTask(sandbox);
    const result = stateStream(session, { action: "check-plan", stream: "approved-hook", plan: approvedPlan() + padding }, deps);
    expect(result.status).toBe("refused");
    expect(result.text).toMatch(/^warning · plan\.mdcx /m);
    expect(result.text).not.toMatch(/^warning · goal\.mdcx /m);
  });

  it("should build the projections from the plan, journal the approval, and save everything in one call", fullSave, () => {
    const { sandbox, root, session, deps } = approval();
    const journal = withJournal(sandbox);

    const result = stateStream(session, input(), deps);

    expect(result.text.split("\n")[0]).toMatch(/^ok · plan saved · approval sha256 [0-9a-f]{64}$/);
    expect(result.status).toBe("ok");
    expect(result.text).toMatch(/goal\.mdcx · rebuilt with 2 criteria and 2 scope entries/);
    expect(result.text).toMatch(/state\.mdcx · 1 task\(s\) added, 1 updated/);
    expect(result.text).toMatch(/journal · appended event-9-1/);
    expect(result.text).toMatch(/wrote .*goal\.mdcx/);
    expect(result.text).not.toMatch(TOKEN_SHAPE);

    for (const [kind, file] of [["charter", "goal"], ["stream", "state"], ["plan", "plan"]] as const) {
      expect(decodeDocument(readFileSync(join(sandbox.work, `${file}.mdcx`), "utf8"), kind, `works/approved-hook/${file}.mdcx`).status).toBe("decoded");
    }

    expect(readFileSync(join(sandbox.work, "state.mdcx"), "utf8")).toContain("task-HKE");
    expect(readFileSync(join(sandbox.work, "plan.mdcx"), "utf8")).toContain("Build HKE after LFE");
    expect(readFileSync(journal, "utf8")).toMatch(/eventType: revision/);
    expect(existsSync(join(root, "works/approved-hook/artifacts/plan-approvals"))).toBe(true);

    const again = stateStream(session, input(), deps);

    expect(again.unchanged).toBe(true);
    expect(again.text.split("\n")[0]).toBe("ok · plan already approved and journaled");
    expect(again.text).toContain("journal · already records this approval");
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });

  it("should not take a journal that merely mentions the marker for an approval already journaled", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const digest = createHash("sha256").update(approvedPlan()).digest("hex");

    appendFileSync(journal, `\nA note quoting Approved plan ${digest} and approval 0000000000000000.\n`);

    const result = stateStream(session, input(), deps);

    expect(result.text.split("\n")[0]).toMatch(/^ok · plan saved/);
    expect(result.text).toMatch(/journal · appended/);
  });

  it("should fail, saving and journaling nothing, when the approval helper answers nothing usable", () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = [readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")];
    const result = stateStream(session, input(), { ...deps, helper: { ...deps.helper, env: { ...deps.helper.env, PATH: "/nonexistent" } } });

    expect(result.status).toBe("failed");
    expect(result.text).toContain("answered nothing usable");
    expect([readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")]).toEqual(before);
  });

  it("should stamp the approval record with the stream before the helper runs, so a failed save still binds it", () => {
    const { sandbox, session, deps } = approval();

    withJournal(sandbox);

    const result = stateStream(session, input(), { ...deps, helper: { ...deps.helper, env: { ...deps.helper.env, PATH: "/nonexistent" } } });
    const record = JSON.parse(readFileSync(join(deps.approvals, `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`), "utf8")) as { work_id?: string };

    expect([result.status, record.work_id]).toEqual(["failed", "approved-hook"]);
    expect(stateStream(session, input({ stream: "another-stream" }), deps).text).toContain("already consumed by stream approved-hook");
  });

  it("should refuse the same approval in a second stream, and from another session", fullSave, () => {
    const { sandbox, root, session, deps } = approval();

    withJournal(sandbox);

    expect(stateStream(session, input(), deps).status).toBe("ok");

    const record = JSON.parse(readFileSync(join(deps.approvals, `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`), "utf8")) as { work_id?: string };

    expect(record.work_id).toBe("approved-hook");

    const second = stateStream(session, input({ stream: "another-stream" }), deps);

    expect(second.status).toBe("refused");
    expect(second.text).toContain("already consumed by stream approved-hook");
    expect(stateStream(liveOn(root, "session-b"), input(), deps).text).toContain("another session");
  });

  /**
   * the approval evidence a save recorded for a plan
   * @param sandbox the sandbox
   * @param plan the approved plan
   * @returns the recorded approved bytes, or undefined when none were recorded
   */
  function recorded(sandbox: { readonly work: string }, plan: string): string | undefined {
    const path = join(sandbox.work, "artifacts/plan-approvals", `${createHash("sha256").update(plan).digest("hex")}.txt`);

    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  }

  it("should record the approval of a plan missing a heading, return the heading as a finding, and publish nothing", () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = [readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")];
    const plan = approvedPlan({ without: "boundary" });
    recordApproval(deps.approvals, "codex:turn-approved", plan);

    const result = stateStream(session, input({ plan }), deps);

    expect(result.status).toBe("needs_repair");
    expect(result.text.split("\n")[0]).toMatch(/^needs_repair · approval recorded · approval sha256 [0-9a-f]{64}; no projection was saved$/);
    expect(result.text).toContain("finding · the plan has no 'Boundary' heading");
    expect([readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")]).toEqual(before);
    expect(recorded(sandbox, plan)).toBe(plan);
    expect(existsSync(join(sandbox.work, "artifacts/plan-approvals/events"))).toBe(false);
  });

  it("should record the approval of a task with no owner and return it as a finding, journaling nothing", () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = readFileSync(journal, "utf8");
    recordApproval(deps.approvals, "codex:turn-approved", approvedPlan({ role: "" }));

    const result = stateStream(session, input({ plan: approvedPlan({ role: "" }) }), deps);

    expect(result.status).toBe("needs_repair");
    expect(result.text).toContain("finding · task-HKE has no owner");
    expect(readFileSync(journal, "utf8")).toBe(before);
  });

  it("should persist an approved plan whose new task is marked done after one approval and a format repair", fullSave, () => {
    const { sandbox, root, session, deps } = approval();
    const journal = withJournal(sandbox);
    const plan = approvedPlan({ status: "done" });
    recordApproval(deps.approvals, "codex:turn-approved", plan);

    const first = stateStream(session, input({ plan }), deps);

    expect(first.status).toBe("needs_repair");
    expect(first.text).toContain("finding · task-HKE is new and marked 'done'");
    expect(recorded(sandbox, plan)).toBe(plan);

    const repaired = stateStream(session, input({ plan, repaired: approvedPlan() }), deps);
    const event = JSON.parse(readFileSync(join(root, "works/approved-hook/artifacts/plan-approvals/events", `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`), "utf8")) as Record<string, unknown>;

    expect(repaired.status).toBe("ok");
    expect(repaired.text.split("\n")[0]).toBe(`ok · plan saved · approval sha256 ${createHash("sha256").update(plan).digest("hex")}`);
    expect(repaired.text).toContain(`projected the format repair sha256 ${createHash("sha256").update(approvedPlan()).digest("hex")}`);
    expect(event).toMatchObject({ sha256: createHash("sha256").update(plan).digest("hex"), repair_sha256: createHash("sha256").update(approvedPlan()).digest("hex") });
    const saved = decodeDocument(readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), "stream", "works/approved-hook/state.mdcx");
    const blocks = saved.status === "decoded" ? (saved.document.blocks as readonly { readonly ref?: string; readonly attributes?: { readonly status?: string } }[]) : [];

    expect(blocks.find((block) => block.ref === "task-HKE")?.attributes?.status).toBe("planned");
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
    expect(readFileSync(journal, "utf8")).toContain(`format repair ${createHash("sha256").update(approvedPlan()).digest("hex")}`);
    expect(stateStream(session, input({ plan, repaired: approvedPlan() }), deps).text.split("\n")[0]).toBe("ok · plan already approved and journaled");
  });

  it("should approve from absolute paths while binding only the original plan bytes", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const plan = approvedPlan({ status: "done" });
    const original = join(sandbox.root, "approved.md");
    const repaired = join(sandbox.root, "repaired.md");
    recordApproval(deps.approvals, "codex:turn-approved", plan);
    writeFileSync(original, plan);
    writeFileSync(repaired, approvedPlan());
    const call = input({ plan: original, repaired });
    expect(stateStream(session, call, deps).status).toBe("ok");
    expect(stateStream(session, call, deps).status).toBe("ok");
    expect(recorded(sandbox, plan)).toBe(plan);
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });

  it("should record the approval and publish its repair in one call when the repair arrives with a plan that cannot be projected", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const plan = approvedPlan({ status: "done" });
    recordApproval(deps.approvals, "codex:turn-approved", plan);

    const result = stateStream(session, input({ plan, repaired: approvedPlan() }), deps);

    expect(result.status).toBe("ok");
    expect(recorded(sandbox, plan)).toBe(plan);
    expect(existsSync(join(sandbox.work, "artifacts/plan-approvals/findings", `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`))).toBe(true);
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });

  it("should refuse a repair sent with a plan that needs none, publishing and journaling nothing", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = [readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")];
    recordApproval(deps.approvals, "codex:turn-approved", approvedPlan());

    const result = stateStream(session, input({ plan: approvedPlan(), repaired: approvedPlan({ role: "Reviewer" }) }), deps);

    expect(result.status).toBe("refused");
    expect([readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")]).toEqual(before);
    expect(stateStream(session, input({ plan: approvedPlan() }), deps).status).toBe("ok");
  });

  it("should refuse a malformed repair of a plan that needs none without recording it, so no later repair publishes under it", () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = [readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")];
    recordApproval(deps.approvals, "codex:turn-approved", approvedPlan());

    const malformed = stateStream(session, input({ plan: approvedPlan(), repaired: "# Not a plan\n\nNothing here.\n" }), deps);
    const changed = stateStream(session, input({ plan: approvedPlan(), repaired: approvedPlan({ role: "Reviewer" }) }), deps);

    expect([malformed.status, changed.status]).toEqual(["refused", "refused"]);
    expect(recorded(sandbox, approvedPlan())).toBeUndefined();
    expect([readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")]).toEqual(before);
  });

  it("should persist an approved plan whose Context pushes the task registry past 16384 bytes in one call", fullSave, () => {
    const { sandbox, session, deps } = approval();
    withJournal(sandbox);
    const plan = approvedPlan().replace("- **Assumptions** — None.", `- **Assumptions** — None.\n- **Background** — ${"A long account of how the stream reached this point. ".repeat(400)}`);
    recordApproval(deps.approvals, "codex:turn-approved", plan);

    const result = stateStream(session, input({ plan }), deps);

    expect(result.status).toBe("ok");
    expect(Buffer.byteLength(readFileSync(join(sandbox.work, "state.mdcx"), "utf8"))).toBeGreaterThan(16_384);
  });

  it("should take the plan from the file an absolute path names, after a preview of the same plan", fullSave, () => {
    const { sandbox, session, deps } = approval();
    withJournal(sandbox);
    const path = join(sandbox.root, "approved-plan.md");
    writeFileSync(path, approvedPlan());

    expect(stateStream(session, { action: "check-plan", stream: "approved-hook", plan: approvedPlan() }, deps).status).toBe("ok");

    const result = stateStream(session, input({ plan: path }), deps);

    expect(result.status).toBe("ok");
    expect(recorded(sandbox, approvedPlan())).toBe(approvedPlan());
  });

  it("should refuse a one-line plan that names no file, leaving the approval unspent", () => {
    const { sandbox, session, deps } = approval();
    withJournal(sandbox);

    const result = stateStream(session, input({ plan: "plans/approved-plan.md" }), deps);
    const record = JSON.parse(readFileSync(join(deps.approvals, `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`), "utf8")) as { work_id?: string };

    expect(result.status).toBe("refused");
    expect(record.work_id).toBeUndefined();
    expect(existsSync(join(sandbox.work, "artifacts"))).toBe(false);
  });

  it("should refuse at the gates before writing anything", () => {
    const { sandbox, session, deps } = approval();
    const before = readFileSync(join(sandbox.work, "state.mdcx"), "utf8");

    expect(stateStream(session, input({ source: "codex:unrecorded" }), deps).text).toContain("no approval record names source");
    expect(stateStream(session, input({ source: undefined }), deps).status).toBe("refused");
    expect(stateStream(session, input({ plan: "  " }), deps).text).toBe("refused · approve-plan needs plan: the approved plan, exactly as approved");
    expect(stateStream(session, input(), deps).text).toContain("has no state/journal.mdcx");
    expect(readFileSync(join(sandbox.work, "state.mdcx"), "utf8")).toBe(before);
    expect(existsSync(join(sandbox.work, "artifacts"))).toBe(false);
  });

  it("should refuse while another session holds the lease", () => {
    const { session, deps } = approval();

    stateStream(liveOn(session.root, "session-b"), { action: "lease", stream: "approved-hook", op: "ensure" });

    const result = stateStream(session, input(), deps);

    expect(result.status).toBe("lease_lost");
    expect(result.text).toContain("held by session session-b");
  });

  it("should say not_found for a stream that was never opened", () => {
    const { session, deps } = approval();

    expect(stateStream(session, input({ stream: "never-opened" }), deps).status).toBe("not_found");
  });

  it("should refuse a source no approval record names, writing nothing", () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = [readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")];
    const result = stateStream(session, input({ source: "codex:turn-invented" }), deps);

    expect(result.status).toBe("refused");
    expect(result.text).toContain("no approval record names source 'codex:turn-invented'");
    expect([readFileSync(join(sandbox.work, "state.mdcx"), "utf8"), readFileSync(journal, "utf8")]).toEqual(before);
  });

  it("should refuse a recorded source presented with a different plan", () => {
    const { sandbox, session, deps } = approval();

    withJournal(sandbox);

    const result = stateStream(session, input({ plan: `${approvedPlan()}\n- an extra line the user never approved` }), deps);

    expect(result.status).toBe("refused");
    expect(result.text).toContain("binds a different plan");
  });

  it("should accept a record that binds the source only, and say the plan content is unbound", fullSave, () => {
    const { sandbox, session, approvals, deps } = approval();

    withJournal(sandbox);
    recordApproval(approvals, "codex:turn-approved", undefined);

    const result = stateStream(session, input(), deps);

    expect(result.status).toBe("ok");
    expect(result.text).toContain("binds the source but not this plan's content");
  });

  it("should refuse a record file the agent could have written for anyone to read or change", () => {
    const { sandbox, session, approvals, deps } = approval();

    withJournal(sandbox);
    spawnSync("chmod", ["666", join(approvals, `${createHash("sha256").update("codex:turn-approved").digest("hex")}.json`)]);

    expect(stateStream(session, input(), deps).text).toContain("not a private regular file");
  });

  it("should save a plan whose remainder is over the limit, warn naming it, and journal the approval", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const long = `${approvedPlan()}\n\n${"A long paragraph of direction text. ".repeat(3000)}`;

    recordApproval(deps.approvals, "codex:turn-approved", long);

    const result = stateStream(session, input({ plan: long }), deps);

    expect(result.status).toBe("ok");
    expect(result.text).toMatch(/^warning · plan\.mdcx /m);
    expect(Buffer.byteLength(readFileSync(join(sandbox.work, "plan.mdcx")))).toBeGreaterThan(16_384);
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });

  it("should return an oversized plan whose projections fail their checks for repair, carrying the size warning", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const before = readFileSync(journal, "utf8");
    const long = `${approvedPlan()}\n\n${"A long paragraph of direction text. ".repeat(3000)}`;

    unknownCurrentTask(sandbox);
    recordApproval(deps.approvals, "codex:turn-approved", long);

    const result = stateStream(session, input({ plan: long }), deps);

    expect(result.status).toBe("needs_repair");
    expect(result.text).toMatch(/^finding · /m);
    expect(result.text).toMatch(/^warning · plan\.mdcx /m);
    expect(readFileSync(journal, "utf8")).toBe(before);
    expect(recorded(sandbox, long)).toBe(long);
  });

  it("should return partial with the resend when the journal append fails after the save, and journal once on the resend", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);
    const broken = stateStream(session, input(), { ...deps, writer: () => { throw new Error("disk full"); } });

    expect(broken.status).toBe("partial");
    expect(broken.text).toContain("the plan is saved, but the journal event failed");
    expect(broken.text).toContain("resend approve-plan with the same plan and source");
    expect(readFileSync(journal, "utf8")).not.toMatch(/eventType: revision/);

    const resent = stateStream(session, input(), deps);

    expect(resent.status).toBe("ok");
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });

  it("should refuse the same source for a different plan, as the helper does, and journal nothing more", fullSave, () => {
    const { sandbox, session, deps } = approval();
    const journal = withJournal(sandbox);

    stateStream(session, input(), deps);

    const revised = `${approvedPlan()}\n\nA revised closing note.`;

    recordApproval(deps.approvals, "codex:turn-approved", revised);

    expect(stateStream(session, input({ plan: revised }), deps).status).toBe("refused");
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });
});

/** these specs run `state-write` and the approval helper as processes, which a loaded full run slows past the default timeout */
describe("fn:stateStream checkpoint and handover", { timeout: 30_000 }, () => {
  /**
   * a session holding the lease and tracking a checkpoint
   * @returns the tree and the session
   */
  function working() {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });

    expect(stateStream(session, { action: "checkpoint", op: "track" }).text).toBe("ok · checkpoint track · generation 0 current");

    return { tree, session };
  }

  it("should mark a material change and acknowledge it through the lease", () => {
    const { tree, session } = working();

    expect(stateStream(session, { action: "checkpoint", op: "dirty", reason: "changed the plan", eventId: "e1" }).text).toBe("ok · checkpoint dirty · generation 1 pending");
    expect(stateStream(session, { action: "checkpoint", op: "dirty" }).text).toBe("refused · checkpoint dirty needs reason");
    expect(stateStream(session, { action: "checkpoint" }).text).toBe("refused · checkpoint needs op: track, dirty, or complete");
    expect(existsSync(join(tree.root, "works", WORK, "state/checkpoints"))).toBe(true);
  });

  it("should take a free lease for a checkpoint, and refuse one while another session holds it", () => {
    const tree = createStateTree();

    expect(stateStream(liveOn(tree.root, "session-a"), { action: "checkpoint", stream: WORK, op: "track" }).status).toBe("ok");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
    expect(stateStream(liveOn(tree.root, "session-b"), { action: "checkpoint", stream: WORK, op: "track" }).status).toBe("lease_lost");
  });

  it("should give back a lease it took for a checkpoint that saves nothing, and keep one it saved under", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    expect(stateStream(session, { action: "checkpoint", stream: WORK, op: "dirty", reason: "changed the plan" }).status).toBe("failed");
    expect(leaseOf(tree.root)).toBeUndefined();
    expect(stateStream(session, { action: "checkpoint", stream: WORK, op: "complete" }).status).toBe("ok");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
  });

  it("should hand over in one call: journal event, overview row, checkpoint, and the lease released", () => {
    const { tree, session } = working();

    const result = stateStream(session, { action: "handover", summary: "Finished the contract tests.", next: "Open the pull request." });

    expect(result.text.split("\n")[0]).toBe(`ok · handed over ${WORK}`);
    expect(result.text).toMatch(/\njournal · appended event-\d+-\d+ to the journal/);
    expect(result.text).toMatch(/\noverview · updated the overview row stream-atlas-billing/);
    expect(result.text).toMatch(/\ncheckpoint · /);
    expect(result.text).toMatch(/\nlease · released$/);
    expect(result.status).toBe("ok");
    expect(tree.read("overview.mdcx")).toContain("nextAction: Open the pull request.");
    expect(tree.read(`works/${WORK}/state/journal.mdcx`)).toContain("Finished the contract tests.");
    expect(leaseOf(tree.root)).toBeUndefined();
    expect(session.open).toBeUndefined();
    expect(result.text).not.toMatch(TOKEN_SHAPE);
  });

  it("should date the stream's overview row as it hands over", () => {
    const { tree, session } = working();

    tree.write("overview.mdcx", tree.read("overview.mdcx").replace("{phase: working, headline: Typed state contract", "{phase: working, lastProgress: 2026-11-20, headline: Typed state contract"));

    const result = stateStream(session, { action: "handover", summary: "Picked the stream back up.", next: "Write the per-kind fixtures." });

    expect(result.status, result.text).toBe("ok");
    expect(tree.read("overview.mdcx").split("\n").find((line) => line.endsWith(`#stream-${WORK}`))).toContain(`lastProgress: ${new Date().toISOString().slice(0, 10)}`);
    expect(result.stale).toBeUndefined();
  });

  it("should carry the overview write's soft-limit warning on the handover reply", () => {
    const { tree, session } = working();

    tree.write("overview.mdcx", tree.read("overview.mdcx").replace("Layer 1 of the typed state dashboard.", "x".repeat(17_000)));

    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." });

    expect(result.status, result.text).toBe("ok");
    expect(result.warning).toMatch(/^overview\.mdcx is [\d,]+ bytes, over its 16,384-byte soft limit; check stale streams/);
  });

  it("should keep the lease and name what to resend when a step fails after others landed", () => {
    const { tree, session } = working();
    const checkpoint = ((action: string) => {
      if (action === "track") return { generation: 1, status: "pending" };

      throw new Error("generation moved");
    }) as never;

    const partial = stateStream(session, { action: "handover", summary: "Done again.", next: "Ship it." }, { checkpoint });

    expect(partial.status).toBe("partial");
    expect(partial.text).toContain("handover of atlas-billing stopped at checkpoint; the lease is kept");
    expect(partial.text).toMatch(/journal · appended/);
    expect(partial.text).toMatch(/overview · updated/);
    expect(partial.text).toContain("checkpoint · failed: generation moved");
    expect(partial.text).toContain('resend handover with skip: ["journal", "overview"]');
    expect(tree.read("overview.mdcx")).toContain("nextAction: Ship it.");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
    expect(session.open).toBe(WORK);
  });

  it("should keep the lease when the first step fails and write nothing", () => {
    const { tree, session } = working();

    rmSync(join(tree.root, "works", WORK, "state/journal.mdcx"));

    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." });

    expect(result.status).toBe("partial");
    expect(result.text).toContain("stopped at journal; the lease is kept");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
    expect(tree.read("overview.mdcx")).not.toContain("nextAction: Ship.");
  });

  it("should name each landed step once in the resend list even when it was skipped", () => {
    const { session } = working();
    const checkpoint = ((action: string) => {
      if (action === "track") return { generation: 1, status: "pending" };

      throw new Error("generation moved");
    }) as never;
    const partial = stateStream(session, { action: "handover", summary: "Done.", next: "Ship.", skip: ["journal"] }, { checkpoint });

    expect(partial.text).toContain('resend handover with skip: ["journal", "overview"]');
  });

  it("should report a lease it could not release as partial, not ok", () => {
    const { tree, session } = working();

    writeFileSync(join(tree.root, "works", WORK, "lease.json"), JSON.stringify({ ...leaseOf(tree.root), token_sha256: "0".repeat(64) }));

    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship.", skip: ["journal", "overview", "checkpoint"] });

    expect(result.status).not.toBe("ok");
  });

  it("should say a resend cannot release a lease that changed hands during the handover, and return partial", () => {
    const tree = createStateTree();
    const lease = join(tree.root, "works", WORK, "lease.json");
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });

    const checkpoint = ((_action: string) => {
      writeFileSync(lease, JSON.stringify({ ...leaseOf(tree.root), token_sha256: "0".repeat(64) }));

      return { generation: 1, status: "pending" };
    }) as never;
    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." }, { checkpoint });

    expect(result.status).toBe("partial");
    expect(result.text).toContain("the lease was not released");
    expect(result.text).toContain("a resend cannot release it");
    expect(result.text).not.toContain("resend handover with every step");
  });

  it("should report a busy guard on the final release as one a resend can clear", () => {
    const { tree, session } = working();
    const checkpoint = ((_action: string) => {
      writeFileSync(join(tree.root, "works", WORK, ".lease.takeover"), `${process.pid}:test\n`);

      return { generation: 1, status: "pending" };
    }) as never;
    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." }, { checkpoint });

    expect(result.status).toBe("partial");
    expect(result.text).toContain("lease guard is busy");
    expect(result.text).toContain("resend handover with every step in skip to release it");
  });

  it("should resend only the steps that did not land", () => {
    const { tree, session } = working();
    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship.", skip: ["journal", "overview", "checkpoint"] });

    expect(result.text).toContain("journal · skipped, landed earlier");
    expect(result.text).toMatch(/\nlease · released$/);
    expect(leaseOf(tree.root)).toBeUndefined();
  });

  it("should refuse a handover without a summary, with a long next action, or of a stream another session holds", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(sessionOn(tree.root, "session-b"), { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "handover", stream: WORK }).text).toBe("refused · handover needs summary");
    expect(stateStream(session, { action: "handover", stream: WORK, summary: "x", next: "n".repeat(201) }).text).toContain("at most 200");
    expect(stateStream(session, { action: "handover", stream: WORK, summary: "x" }).status).toBe("lease_lost");
    expect(stateStream(session, { action: "handover", stream: "no-such", summary: "x" }).status).toBe("not_found");
  });

  it("should take a handover's summary as its next action when it names none", () => {
    const { tree, session } = working();

    expect(stateStream(session, { action: "handover", summary: "Paused before the review." }).status).toBe("ok");
    expect(tree.read("overview.mdcx")).toContain("nextAction: Paused before the review.");
  });

  it("should add an overview row when the stream has none", () => {
    const { tree, session } = working();

    tree.write("overview.mdcx", tree.read("overview.mdcx").replace(/\n:: state:stream-row[^\n]*\n[^\n]*\n/, "\n"));

    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." });

    expect(result.text).toMatch(/\noverview · added the overview row stream-atlas-billing/);
    expect(tree.read("overview.mdcx").split("\n").find((line) => line.endsWith("#stream-atlas-billing"))).toContain(`lastProgress: ${new Date().toISOString().slice(0, 10)}`);
  });
});

/** these specs write under a real lease, as the handover specs do */
describe("fn:stateStream phase moves", { timeout: 30_000 }, () => {
  const statePath = `works/${WORK}/state.mdcx`;
  const journalPath = `works/${WORK}/state/journal.mdcx`;
  const pull = { number: 511, url: "https://github.com/example/repository/pull/511", repository: "example/repository", head: "feat/atlas-billing/02-moves" };
  const coding = { delivery: "coding", pullRequests: [{ ...pull, status: "open" }] };
  const merged = [{ ...pull, status: "merged", mergedRevision: "9e94cf12" }];
  const receipt = { landing: ["#ev-contract-tests"], promotion: { mode: "not-required", evidence: "#ev-contract-tests" } };
  const wait = "the user's review and merge of #511";

  /**
   * a tree whose stream sits at a phase with every required task done, holding no submission or completion, and a session holding its lease
   * @param phase the phase
   * @param edit changes the stream's source further
   * @returns the tree and the session
   */
  function at(phase: string, edit: (source: string) => string = (source) => source) {
    const tree = createStateTree();
    const source = example("stream").replace("phase: completed", `phase: ${phase}`).replace(/:: state:submission[^\n]*\n?/, "").replace(/:: state:completion[^\n]*\n?/, "");

    tree.write(statePath, edit(source));

    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });

    return { tree, session };
  }

  /**
   * reads the stream root as the codec decodes it
   * @param tree the tree
   * @returns its front matter, and each node's attributes by type
   */
  function stateOf(tree: { read: (path: string) => string }) {
    const decoded = decodeDocument(tree.read(statePath), "stream", statePath);

    if (decoded.status !== "decoded") throw new Error("the stream does not decode");

    const nodes = decoded.document.blocks.filter((block) => "type" in block) as unknown as readonly { type: string; attributes: Record<string, unknown> }[];

    return { root: decoded.document.attributes as unknown as Record<string, unknown>, nodes: (type: string) => nodes.filter((node) => node.type === type).map((node) => node.attributes) };
  }

  /**
   * reads the stream's overview row
   * @param tree the tree
   * @returns its attributes
   */
  function rowOf(tree: { read: (path: string) => string }): Record<string, unknown> | undefined {
    const decoded = decodeDocument(tree.read("overview.mdcx"), "overview", "overview.mdcx");

    if (decoded.status !== "decoded") throw new Error("the overview does not decode");

    return (decoded.document.blocks.find((block) => "ref" in block && block.ref === `stream-${WORK}`) as { attributes: Record<string, unknown> } | undefined)?.attributes;
  }

  /**
   * submits the stream for review
   * @param session the session
   * @param extra inputs beside the summary
   * @returns the reply
   */
  const submitted = (session: StreamSession, extra: Partial<StreamInput> = {}) => stateStream(session, { action: "submit", submission: coding, blockedOn: wait, summary: "Opened #511.", ...extra });

  it("should submit a working stream for review: submission, phase, blocker, journal event, and overview row in one write", () => {
    const { tree, session } = at("working");

    const result = submitted(session);
    const { root, nodes } = stateOf(tree);

    expect(result.status).toBe("ok");
    expect(result.text.split("\n")[0]).toBe(`ok · ${WORK} is reviewing`);
    expect(root).toMatchObject({ phase: "reviewing", blockedOn: wait, nextAction: `Await ${wait}, then state_stream complete with the landing evidence, or reopen if the verdict sends the work back.` });
    expect(nodes("submission")).toEqual([coding]);
    expect(tree.read(journalPath)).toContain("Opened #511.");
    expect(rowOf(tree)).toMatchObject({ phase: "reviewing", blockedOn: wait, nextAction: root.nextAction });
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
  });

  it("should submit past the overview's soft limit and carry its warning on the reply", () => {
    const { tree, session } = at("working");

    tree.write("overview.mdcx", tree.read("overview.mdcx").replace("Layer 1 of the typed state dashboard.", "x".repeat(17_000)));

    const result = submitted(session);

    expect(result.status, result.text).toBe("ok");
    expect(rowOf(tree)).toMatchObject({ phase: "reviewing" });
    expect(tree.read("overview.mdcx").split("\n").find((line) => line.endsWith(`#stream-${WORK}`))).toContain(`lastProgress: ${new Date().toISOString().slice(0, 10)}`);
    expect(result.warning).toMatch(/^overview\.mdcx is [\d,]+ bytes, over its 16,384-byte soft limit; check stale streams/);
  });

  it("should submit a planned stream whose tasks are done, and replace the submission when a reviewing stream submits again", () => {
    const { tree, session } = at("planned");

    const first = stateStream(session, { action: "submit", submission: coding, summary: "Opened #511." });
    const again = stateStream(session, { action: "submit", submission: { delivery: "coding", pullRequests: [{ ...pull, number: 512, status: "open" }] }, summary: "Replaced #511 with #512." });
    const { root, nodes } = stateOf(tree);

    expect([first.status, again.status]).toEqual(["ok", "ok"]);
    expect(root.blockedOn).toBeUndefined();
    expect(root.nextAction).toBe("Await the submission's landing, then state_stream complete with the landing evidence, or reopen if the verdict sends the work back.");
    expect(nodes("submission").map((submission) => (submission.pullRequests as { number: number }[])[0]?.number)).toEqual([512]);
  });

  it("should record a non-coding submission and add the overview row a stream lacks, even beside a row whose ref shares its prefix", () => {
    const { tree, session } = at("working");
    const submission = { delivery: "non-coding", deliverables: [{ title: "Runbook", locator: { uri: "https://example.com/runbook" }, reviewed: true }], accepter: "the user" };

    tree.write("overview.mdcx", tree.read("overview.mdcx").replace(`#stream-${WORK}`, `#stream-${WORK}-two`));

    const result = submitted(session, { submission, blockedOn: "the user's acceptance of the runbook" });

    expect(result.status).toBe("ok");
    expect(stateOf(tree).nodes("submission")).toEqual([submission]);
    expect(rowOf(tree)).toMatchObject({ phase: "reviewing", blockedOn: "the user's acceptance of the runbook", headline: "Opened #511." });
  });

  it("should take an explicit next action, and a shorter derived one when the blocker is long", () => {
    const { tree, session } = at("working");

    expect(submitted(session, { next: "Ping the reviewer." }).status).toBe("ok");
    expect(stateOf(tree).root.nextAction).toBe("Ping the reviewer.");
    expect(submitted(session, { blockedOn: `the review of ${"every module ".repeat(15)}` }).status).toBe("ok");
    expect(rowOf(tree)?.nextAction).toBe("Await the landing that blockedOn names, then state_stream complete, or reopen if the verdict sends the work back.");
  });

  const task = ":: state:task {status: planned, summary: Write the docs, targets: [], dependsOn: [], required: true, acceptance: [], owner: {role: Tech lead}} #task-DOC\n  Docs.\n\n";

  it.each([
    ["no submission", "working", { submission: undefined }, "refused · submit needs submission"],
    ["a submission the schema refuses", "working", { submission: { delivery: "coding", pullRequests: [] } }, "refused · submission does not meet the schema: pullRequests:"],
    ["a submission that is not an object", "working", { submission: "coding" }, "refused · submission does not meet the schema: (root):"],
    ["no summary", "working", { summary: " " }, "refused · submit needs summary"],
    ["a next action over 200 characters", "working", { next: "x".repeat(201) }, "refused · next is 201 characters"],
    ["a completed stream", "completed", {}, `refused · ${WORK} is completed; submit takes a planned or working stream`],
    ["a placeholder blocker", "working", { blockedOn: "none" }, "refused · nothing written"],
  ] as const)("should refuse a submit with %s, writing nothing", (_, phase, extra, reply) => {
    const { tree, session } = at(phase, (source) => (phase === "completed" ? example("stream") : source));
    const before = tree.read(statePath);

    const result = submitted(session, extra as Partial<StreamInput>);

    expect(result.status).toBe("refused");
    expect(result.text).toContain(reply);
    expect(tree.read(statePath)).toBe(before);
  });

  it("should refuse a submit while a required task is not done, naming it", () => {
    const { tree, session } = at("working", (source) => source.replace(":: state:note", `${task}:: state:note`));
    const before = tree.read(statePath);

    expect(submitted(session).text).toBe("refused · required tasks are not done: task-DOC (planned); finish them, or revise the plan, before submitting");
    expect(tree.read(statePath)).toBe(before);
  });

  it("should take a free lease for a move, as an update does", () => {
    const { tree, session } = at("working");

    stateStream(session, { action: "lease", op: "release" });

    expect(submitted(liveOn(tree.root, "session-b"), { stream: WORK }).status).toBe("ok");
    expect(stateOf(tree).root.phase).toBe("reviewing");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-b");
  });

  it("should give back a lease it took for a move that refuses, and keep one the session already held", () => {
    const { tree, session } = at("working");

    expect(stateStream(session, { action: "reopen", summary: "Back." }).status).toBe("refused");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");

    stateStream(session, { action: "lease", op: "release" });

    expect(stateStream(liveOn(tree.root, "session-b"), { action: "reopen", stream: WORK, summary: "Back." }).status).toBe("refused");
    expect(leaseOf(tree.root)).toBeUndefined();
  });

  it("should give back a lease it took to publish what is already published", () => {
    const tree = createStateTree();
    const publish = (session: string) => stateStream(liveOn(tree.root, session), { action: "publish", stream: WORK, retrospective: example("retrospective").replaceAll("state-lease", WORK) });

    expect(publish("session-a").status).toBe("ok");
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");

    rmSync(join(tree.root, "works", WORK, "lease.json"));

    expect(publish("session-b")).toMatchObject({ status: "ok", unchanged: true });
    expect(leaseOf(tree.root)).toBeUndefined();
  });

  it("should take its own lease back for a move after a restart, journaling it before the move reads the stream", () => {
    const { tree } = at("working");

    orphan(tree.root, 120);

    const result = submitted(liveOn(tree.root, "session-a"), { stream: WORK });

    expect(result.status, result.text).toBe("ok");
    expect(result.text.split("\n")[1]).toMatch(/^took back this session's own lease after a server restart .*; journal appended event-\d+-\d+ to the journal/);
    expect(stateOf(tree).root.phase).toBe("reviewing");
    expect(tree.read(journalPath)).toMatch(/eventType: lease[^\n]*took back this session's own lease/);
    expect(tree.read(journalPath)).toContain("Opened #511.");
  });

  it("should refuse a move while another session holds the lease, and for a stream that does not exist", () => {
    const { tree } = at("working");
    const other = liveOn(tree.root, "session-b");

    expect(submitted(other, { stream: WORK }).status).toBe("lease_lost");
    expect(stateStream(other, { action: "reopen", stream: "no-such-work", summary: "Back." }).status).toBe("not_found");
  });

  it("should refuse a move on a stream whose state.mdcx is missing", () => {
    const { tree, session } = at("working");

    rmSync(join(tree.root, statePath));

    expect(submitted(session).text).toBe(`refused · ${WORK}'s state.mdcx is missing or does not parse; run check first`);
  });

  it("should write nothing when the overview is missing or a write fails", () => {
    const { tree, session } = at("working");
    const before = tree.read(statePath);

    rmSync(join(tree.root, "overview.mdcx"));

    const missing = submitted(session);

    tree.write("overview.mdcx", example("overview"));

    const broken = stateStream(session, { action: "submit", submission: coding, summary: "Opened #511." }, { writer: () => () => ({ status: "failed", detail: "disk full" }) });

    expect([missing.status, missing.text]).toEqual(["failed", "failed · overview.mdcx is missing or does not parse"]);
    expect(broken.status).toBe("failed");
    expect(tree.read(statePath)).toBe(before);
    expect(tree.read("overview.mdcx")).toBe(example("overview"));
  });

  const finish = { finish: "task-DOC", evidence: [{ uri: "https://example.com/runs/1" }], summary: "Wrote the docs." } as const;
  const pendingTask = (source: string) => source.replace(":: state:note", `${task}:: state:note`);

  it("should apply the caller's ops and submit in one write, judging the tasks as the ops leave them", () => {
    const { tree, session } = at("working", pendingTask);
    const before = stateOf(tree).root.stateRevision as number;

    const result = submitted(session, { ops: [finish] });
    const { root, nodes } = stateOf(tree);

    expect(result.status, result.text).toBe("ok");
    expect(nodes("task").find(({ summary }) => summary === "Write the docs")).toMatchObject({ status: "done" });
    expect(root).toMatchObject({ phase: "reviewing", stateRevision: before + 1, nextAction: rowOf(tree)?.nextAction });
    expect(root.nextAction).toContain("then state_stream complete");
    // the finish and the move each journal their own event of the one revision
    expect(tree.read(journalPath).match(new RegExp(`#event-${before + 1}-\\d+`, "g"))).toEqual([`#event-${before + 1}-1`, `#event-${before + 1}-2`]);
  });

  it.each([
    ["an op that moves the phase itself", [{ set: "@phase", to: "reviewing" }], "refused", "a stream's phase moves only through state_stream"],
    ["an op whose expected value changed", [{ set: "task-DOC.status", to: "working", expect: "blocked" }], "stale", "task-DOC"],
    ["ops that leave a required task undone", [{ start: "task-DOC" }], "refused", "required tasks are not done: task-DOC (working)"],
  ] as const)("should refuse a submit with %s, writing nothing", (_, ops, status, reply) => {
    const { tree, session } = at("working", pendingTask);
    const before = tree.read(statePath);

    const result = submitted(session, { ops });

    expect(result.status).toBe(status);
    expect(result.text).toContain(reply);
    expect(tree.read(statePath)).toBe(before);
  });

  it.each([
    ["had already rolled", true],
    ["rolls as the ops apply", false],
  ])("should number the move's event after the ops' own when the journal %s", (_, rolled) => {
    const { tree, session } = at("working", rolled ? undefined : pendingTask);
    const padding = Array.from({ length: 80 }, (_entry, index) => `:: state:event {at: 2026-12-05T18:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-CON, summary: ${"Padding ".repeat(20)}} #event-6-${index + 1}\n`);

    tree.write(journalPath, `${tree.read(journalPath)}\n\n${padding.join("\n")}`);
    if (rolled) {
      submitted(session);
      stateStream(session, { action: "reopen", summary: "Sent back." });
    }

    const revision = (stateOf(tree).root.stateRevision as number) + 1;
    const result = submitted(session, { ops: [rolled ? { record: "status", subject: "task-CON", summary: "Fixed the review." } : finish] });

    expect(result.status, result.text).toBe("ok");
    expect(tree.read(`works/${WORK}/state/001-journal.mdcx`).match(new RegExp(`#event-${revision}-\\d+`, "g"))).toEqual([`#event-${revision}-1`, `#event-${revision}-2`]);
  });

  it("should keep the blocker and next action the ops set when the call names neither", () => {
    const submitting = at("working", pendingTask);
    const completing = at("working");
    const next = { owner: "the user", action: "Review #511." };

    submitted(submitting.session, { ops: [{ ...finish, next }] });
    stateStream(completing.session, {
      action: "complete",
      ops: [{ set: "@blockedOn", to: "the pricing question" }, { set: "@nextAction", to: "Ask about pricing." }],
      submission: { ...coding, pullRequests: merged },
      ...receipt,
      summary: "Merged #511.",
    });

    expect(stateOf(submitting.tree).root).toMatchObject({ nextOwner: next.owner, nextAction: next.action });
    expect(rowOf(submitting.tree)).toMatchObject({ nextAction: next.action });
    expect(stateOf(completing.tree).root).toMatchObject({ phase: "completed", blockedOn: "the pricing question", nextAction: "Ask about pricing." });
  });

  it.each(["submit", "complete"] as const)("should let the blocker and next action a %s passes win over those its ops set", (action) => {
    const { tree, session } = at("working");
    const named = { blockedOn: "the pricing question", next: "Ask about pricing." };

    const result = stateStream(session, {
      action,
      ops: [{ set: "@blockedOn", to: wait }, { set: "@nextAction", to: "Review #511." }],
      submission: { ...coding, pullRequests: merged },
      ...(action === "complete" ? receipt : {}),
      ...named,
      summary: "Merged #511.",
    } as StreamInput);

    expect(result.status, result.text).toBe("ok");
    expect(stateOf(tree).root).toMatchObject({ blockedOn: named.blockedOn, nextAction: named.next });
    expect(rowOf(tree)).toMatchObject({ blockedOn: named.blockedOn, nextAction: named.next });
  });

  it("should refuse a next action over the overview row's limit that only the ops set, writing nothing", () => {
    const { tree, session } = at("working");
    const before = tree.read(statePath);

    expect(submitted(session, { ops: [{ set: "@nextAction", to: "a".repeat(201) }] })).toEqual({ status: "refused", text: "refused · next is 201 characters; an overview row takes at most 200" });
    expect(tree.read(statePath)).toBe(before);
  });

  it("should count only the caller's ops toward the call's limit", () => {
    const { session } = at("working");
    // a plain edit: a hundred of them are planned against one parse, where each recorded event would parse the stream again
    const op = { set: "@blockedOn", to: wait } as const;

    expect(submitted(session, { ops: Array(101).fill(op) })).toEqual({ status: "refused", text: "refused · 101 ops; a call carries at most 100" });
    expect(submitted(session, { ops: Array(100).fill(op) }).status).toBe("ok");
  });

  it.each([
    ["submit", "reviewing"],
    ["complete", "completed"],
  ] as const)("should answer a resent %s that its ops may have landed, applying none again", (action, phase) => {
    const { tree, session } = at("working", pendingTask);
    const input = { action, ops: [finish], submission: { ...coding, pullRequests: merged }, ...(action === "complete" ? receipt : {}), summary: "Merged #511." } as StreamInput;

    expect(stateStream(session, input).status).toBe("ok");

    const before = tree.read(journalPath);

    expect(stateStream(session, input)).toEqual({ status: "refused", text: expect.stringContaining(`${WORK} is already ${phase}, so these ops may have landed`) });
    expect(tree.read(journalPath)).toBe(before);
  });

  it("should refuse to replace a recorded submission through complete, so no recorded pull request leaves the merge gate", () => {
    const { tree, session } = at("working");
    const input = { action: "complete", ...receipt, submission: { ...coding, pullRequests: merged }, summary: "Merged #511." } as StreamInput;

    submitted(session);

    const reviewing = stateStream(session, input);

    stateStream(session, { action: "reopen", summary: "Sent back." });

    const reopened = stateStream(session, input);

    expect(reviewing).toEqual({ status: "refused", text: `refused · ${WORK} already records its submission; pass what merged in pullRequests, or submit again to replace it` });
    expect(reopened).toEqual({ status: "refused", text: `refused · ${WORK} already records its submission; submit it again, then complete it` });
    expect(stateOf(tree).nodes("submission")).toEqual([coding]);
  });

  it("should complete a stream that was never submitted in one call, on evidence its own ops add", () => {
    const { tree, session } = at("working", pendingTask);
    const evidence = { type: "evidence", ref: "ev-merge", attrs: { locator: { uri: pull.url }, summary: "Merged.", inputs: [{ uri: pull.url }] } };

    const result = stateStream(session, {
      action: "complete",
      ops: [finish, { append: evidence }],
      submission: coding,
      pullRequests: merged,
      landing: ["state/001-evidence.mdcx#ev-merge"],
      promotion: receipt.promotion,
      summary: "Merged #511.",
    });
    const { root, nodes } = stateOf(tree);

    expect(result.status, result.text).toBe("ok");
    expect(root.phase).toBe("completed");
    expect(nodes("submission")).toEqual([{ delivery: "coding", pullRequests: merged }]);
    expect(nodes("completion")).toMatchObject([{ landing: ["state/001-evidence.mdcx#ev-merge"] }]);
    expect(rowOf(tree)).toMatchObject({ phase: "completed" });
  });

  it("should hold a submission passed to complete to the gates submit and complete have", () => {
    const { tree, session } = at("working");
    const done = at("completed");
    const before = tree.read(statePath);
    const input = { action: "complete", ...receipt, submission: coding, summary: "Merged #511." } as StreamInput;

    expect(stateStream(session, input).text).toContain("refused · pull request #511 is open, not merged");
    expect(stateStream(session, { ...input, submission: { delivery: "coding", pullRequests: [] } }).text).toContain("refused · submission does not meet the schema: pullRequests:");
    expect(stateStream(done.session, input).text).toContain(`refused · ${WORK} is completed; complete takes a reviewing stream`);
    expect(tree.read(statePath)).toBe(before);
  });

  it("should complete a reviewing stream on its merged pull requests, clearing the submission wait, so archive waits only for the rest", () => {
    const { tree, session } = at("working");

    submitted(session);

    const result = stateStream(session, { action: "complete", ...receipt, pullRequests: merged, summary: "Merged #511." });
    const { root, nodes } = stateOf(tree);

    expect(result.status).toBe("ok");
    expect(result.text.split("\n")[0]).toBe(`ok · ${WORK} is completed`);
    expect(root.phase).toBe("completed");
    expect(root.blockedOn).toBeUndefined();
    expect(nodes("submission")).toEqual([{ delivery: "coding", pullRequests: merged }]);
    expect(nodes("completion")).toEqual([{ completedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/), ...receipt, outlives: [], decisionDispositions: [] }]);
    expect(tree.read(journalPath)).toContain("Merged #511.");
    expect(rowOf(tree)).toMatchObject({ phase: "completed" });
    expect(rowOf(tree)?.blockedOn).toBeUndefined();
    expect(stateStream(session, { action: "archive" }).text).toMatch(/landed 0\.0 days ago; it rests 3 days/);
  });

  it("should keep a separate unresolved blocker and the landing time it is given", () => {
    const { tree, session } = at("working");
    const submission = { delivery: "non-coding", deliverables: [{ title: "Runbook", locator: { uri: "https://example.com/runbook" }, reviewed: true }], accepter: "the user" };

    submitted(session, { submission });

    const result = stateStream(session, { action: "complete", ...receipt, completedAt: "2026-12-01T00:00:00Z", blockedOn: "the user's call on backlog item 12", summary: "Accepted." });

    expect(result.status).toBe("ok");
    expect(stateOf(tree).root.blockedOn).toBe("the user's call on backlog item 12");
    expect(stateOf(tree).nodes("completion")[0]?.completedAt).toBe("2026-12-01T00:00:00Z");
    expect(rowOf(tree)?.blockedOn).toBe("the user's call on backlog item 12");
  });

  it.each([
    ["no landing", { landing: undefined }, "refused · complete needs landing"],
    ["no promotion", { promotion: undefined }, "refused · complete needs promotion"],
    ["an empty landing", { landing: [] }, "refused · the completion receipt does not meet the schema: landing:"],
    ["a landing time in the future", { completedAt: "2999-01-01T00:00:00Z" }, "refused · completedAt 2999-01-01T00:00:00Z is in the future"],
    ["a pull request still open", { pullRequests: undefined }, "refused · pull request #511 is open, not merged"],
    ["a merged pull request without its revision", { pullRequests: [{ ...pull, status: "merged" }] }, "refused · pullRequests do not meet the schema: pullRequests.0.mergedRevision:"],
    ["no summary", { summary: "" }, "refused · complete needs summary"],
  ] as const)("should refuse a complete with %s, writing nothing", (_, extra, reply) => {
    const { tree, session } = at("working");

    submitted(session);

    const before = tree.read(statePath);
    const result = stateStream(session, { action: "complete", ...receipt, pullRequests: merged, summary: "Merged #511.", ...(extra as Partial<StreamInput>) });

    expect(result.status).toBe("refused");
    expect(result.text).toContain(reply);
    expect(tree.read(statePath)).toBe(before);
  });

  it("should update the recorded pull requests by number, and refuse while one left out is still open", () => {
    const { tree, session } = at("working");
    const second = { ...pull, number: 512, url: "https://github.com/example/repository/pull/512", head: "feat/atlas-billing/03-docs" };

    submitted(session, { submission: { delivery: "coding", pullRequests: [{ ...pull, status: "open" }, { ...second, status: "open" }] } });

    const before = tree.read(statePath);
    const partial = stateStream(session, { action: "complete", ...receipt, pullRequests: merged, summary: "Merged #511." });

    expect(partial.text).toBe("refused · pull request #512 is open, not merged; coding work completes only once every recorded pull request merged, so pass each one in pullRequests as merged with its mergedRevision");
    expect(tree.read(statePath)).toBe(before);

    const unknown = stateStream(session, { action: "complete", ...receipt, pullRequests: [{ ...pull, number: 513, status: "merged", mergedRevision: "9e94cf12" }], summary: "Merged #513." });

    expect(unknown.text).toBe(`refused · pull request #513 is not in ${WORK}'s submission; pullRequests updates the recorded ones by number, so submit again to change which it records`);

    // an MCP client passes the input unshaped, so a single pull request can arrive in place of the list
    const single = stateStream(session, { action: "complete", ...receipt, pullRequests: merged[0] as never, summary: "Merged #511." });

    expect(single.text).toBe("refused · pullRequests is a list of pull requests, each naming the recorded one it updates by number");
    expect(tree.read(statePath)).toBe(before);

    const landed = stateStream(session, { action: "complete", ...receipt, pullRequests: [{ ...second, status: "merged", mergedRevision: "0a1b2c3d" }, ...merged], summary: "Merged the stack." });

    expect(landed.status).toBe("ok");
    expect(stateOf(tree).nodes("submission")[0]?.pullRequests).toEqual([merged[0], { ...second, status: "merged", mergedRevision: "0a1b2c3d" }]);
  });

  it("should complete on pull requests already recorded as merged when it passes none", () => {
    const { tree, session } = at("working");

    submitted(session, { submission: { delivery: "coding", pullRequests: merged } });

    expect(stateStream(session, { action: "complete", ...receipt, summary: "Merged before submission." }).status).toBe("ok");
    expect(stateOf(tree).nodes("submission")).toEqual([{ delivery: "coding", pullRequests: merged }]);
  });

  it("should refuse to complete while a required task is not done, naming it", () => {
    const { tree, session } = at("working");

    submitted(session);
    tree.write(statePath, tree.read(statePath).replace(":: state:note", `${task}:: state:note`));

    expect(stateStream(session, { action: "complete", ...receipt, pullRequests: merged, summary: "Merged #511." }).text).toBe("refused · required tasks are not done: task-DOC (planned); finish them, or revise the plan, before completing");
  });

  it("should keep a blocker the stream carries when submit names none, and reopen should clear it", () => {
    const { tree, session } = at("working", (source) => source.replace("phase: working", "phase: working\nblockedOn: the user's call on backlog item 12"));

    expect(stateStream(session, { action: "submit", submission: coding, summary: "Opened #511." }).status).toBe("ok");
    expect([stateOf(tree).root.blockedOn, rowOf(tree)?.blockedOn]).toEqual(["the user's call on backlog item 12", "the user's call on backlog item 12"]);
    expect(stateStream(session, { action: "reopen", summary: "Back." }).status).toBe("ok");
    expect(stateOf(tree).root.blockedOn).toBeUndefined();
  });

  it("should refuse to complete a stream that is not reviewing, has no submission, or updates pull requests of a non-coding one", () => {
    const working = at("working");
    const bare = at("reviewing");
    const accepted = at("working");

    submitted(accepted.session, { submission: { delivery: "non-coding", deliverables: [{ title: "Runbook", locator: { uri: "https://example.com/runbook" }, reviewed: true }], accepter: "the user" } });

    const input = { action: "complete", ...receipt, pullRequests: merged, summary: "Merged." } as StreamInput;

    expect(stateStream(working.session, input).text).toBe(`refused · ${WORK} is working; complete takes a reviewing stream, or a planned or working one with the submission it never recorded`);
    expect(stateStream(bare.session, input).text).toBe(`refused · ${WORK} records no submission; submit it first`);
    expect(stateStream(accepted.session, input).text).toBe(`refused · pullRequests updates a coding submission, and ${WORK}'s is non-coding`);
  });

  it("should reopen a reviewing stream to working, keeping its submission and clearing the submission wait", () => {
    const { tree, session } = at("working");

    submitted(session);

    const result = stateStream(session, { action: "reopen", summary: "Review asked for a migration test." });
    const { root, nodes } = stateOf(tree);

    expect(result.status).toBe("ok");
    expect(root).toMatchObject({ phase: "working", nextAction: "Plan the work the review sent back, then state_stream submit again." });
    expect(root.blockedOn).toBeUndefined();
    expect(nodes("submission")).toEqual([coding]);
    expect(tree.read(journalPath)).toContain("Review asked for a migration test.");
    expect(rowOf(tree)).toMatchObject({ phase: "working" });
    expect(rowOf(tree)?.blockedOn).toBeUndefined();
  });

  it("should refuse to reopen a stream that is not reviewing, or without a summary", () => {
    const { tree, session } = at("working");
    const before = tree.read(statePath);

    expect(stateStream(session, { action: "reopen", summary: "Back." }).text).toBe(`refused · ${WORK} is working; reopen takes a reviewing stream whose verdict sent the work back`);
    expect(stateStream(session, { action: "reopen" }).text).toBe("refused · reopen needs summary: what happened, for the journal event");
    expect(tree.read(statePath)).toBe(before);
  });
});

/** these specs run `state-write` and the approval helper as processes, which a loaded full run slows past the default timeout */
describe("fn:stateStream edges", { timeout: 30_000 }, () => {
  it("should select a legacy stream's directory without bootstrapping over it", () => {
    const tree = createStateTree();

    tree.write("works/legacy-one/state.md", "# Work state\n");

    const result = stateStream(sessionOn(tree.root, "session-a"), { action: "open", stream: "legacy-one" });

    expect(result.text).toBe("ok · selected legacy-one · lease held until 2026-12-14T10:30:00Z");
    expect(existsSync(join(tree.root, "works", "legacy-one", "state.mdcx"))).toBe(false);
  });

  it("should say not_found for a stream that does not exist on resume and status", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    expect(stateStream(session, { action: "resume", stream: "no-such" }).text).toBe("not_found · no stream no-such; open it first");
    expect(stateStream(session, { action: "status", stream: "no-such" }).text).toBe("not_found · no stream no-such");
  });

  it("should call a corrupt lease file unreadable on status", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/lease.json`, "{nope");

    expect(stateStream(sessionOn(tree.root, "session-a"), { action: "status", stream: WORK }).text.split("\n")[0]).toBe(`status ${WORK} · lease file unreadable`);
  });

  it("should fail the open when the bootstrap cannot be written", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");
    const result = stateStream(session, { action: "open", stream: "doomed-stream" }, { writer: () => () => ({ status: "failed", detail: "disk full" }) });

    expect(result.status).toBe("failed");
    expect(result.text).toContain("bootstrap of doomed-stream wrote nothing");
    expect(session.open).toBeUndefined();
  });

  it("should number a handover event after the events of the same revision", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });
    tree.write(
      `works/${WORK}/state/journal.mdcx`,
      `${tree.read(`works/${WORK}/state/journal.mdcx`).trimEnd()}\n\n:: state:event {at: 2026-12-06T10:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-LFE, summary: Taken} #event-8-1\n`,
    );

    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." });

    expect(result.text).toContain("journal · appended event-8-2 to the journal");
  });

  it("should acknowledge a pending checkpoint during handover", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });
    stateStream(session, { action: "checkpoint", op: "track" });
    stateStream(session, { action: "checkpoint", op: "dirty", reason: "changed", eventId: "e1" });

    const result = stateStream(session, { action: "handover", summary: "Done.", next: "Ship." });

    expect(result.text).toMatch(/\ncheckpoint · acknowledged generation \d+\n/);
  });

  it("should list findings of a damaged document on check", () => {
    const tree = createStateTree();

    tree.write(`works/${WORK}/state/journal.mdcx`, "---\nkind: state\ntype: journal\n---\n:: state:event {unclosed\n");

    const result = stateStream(sessionOn(tree.root, "session-a"), { action: "check", stream: WORK });

    expect(result.status).toBe("ok");
    expect(result.text).toMatch(new RegExp(`^${WORK} has \\d+ structural finding\\(s\\)\\n`));
  });

  it("should refuse to archive a stream that lacks a completion or a readable phase", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });
    tree.write(`works/${WORK}/state.mdcx`, tree.read(`works/${WORK}/state.mdcx`).replace(/completedAt: [^,}\n]+/, "completed: no"));

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain("does not parse");

    tree.write(`works/${WORK}/state.mdcx`, "---\nkind: state\ntype: stream\n---\n:: state:task {unclosed\n");

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain("does not parse");
  });

  it("should fail an approval whose helper cannot resolve the stream, and keep the token out of the reply", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });

    const result = stateStream(session, { action: "approve-plan", stream: WORK, plan: "p", source: "codex:turn-1" }, { helper: { cwd: tree.root, env: { HOME: tree.root } } });

    expect(["refused", "failed"]).toContain(result.status);
    expect(result.text).not.toMatch(TOKEN_SHAPE);
  });
});

/** these specs run `state-write` and the approval helper as processes, which a loaded full run slows past the default timeout */
describe("fn:stateStream token secrecy", { timeout: 30_000 }, () => {
  it("should scrub a token an error carries from every reply", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");
    let seen = "";

    stateStream(session, { action: "open", stream: WORK });

    const checkpoint = ((_action: string, options: { token: string }) => {
      seen = options.token;

      throw new Error(`state-write --token ${options.token} refused`);
    }) as never;
    const result = stateStream(session, { action: "checkpoint", op: "track" }, { checkpoint });

    expect(seen).toMatch(TOKEN_SHAPE);
    expect(result.status).toBe("failed");
    expect(result.text).toBe("failed · state-write --token [token] refused");
    expect(result.text).not.toContain(seen);
  });
});

describe("fn:stateStream check", () => {
  it("should report structural findings read-only", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    const result = stateStream(session, { action: "check", stream: WORK });

    expect(result.status).toBe("ok");
    expect(result.text).toMatch(new RegExp(`^ok · ${WORK} has no structural findings$|^${WORK} has \\d+ structural finding`));
    expect(leaseOf(tree.root)).toBeUndefined();
    expect(stateStream(session, { action: "check", stream: "no-such" }).status).toBe("not_found");
  });

  /** a state root the doctor finds nothing in: one recently completed stream and its overview row */
  const cleanRoot = (): string => {
    const state = new StateRoot();
    const at = daysAgo(1);

    stream(state, WORK, { statusAt: [at] });
    state.overview({ [WORK]: { phase: "completed", nextAction: "Publish the contract pull request.", lastProgress: at.slice(0, 10) } });

    return state.root;
  };

  it("should check the whole state root read-only without an open stream or a lease", () => {
    const root = cleanRoot();
    const session = sessionOn(root, "session-a");

    const result = stateStream(session, { action: "check", scope: "state" });

    expect(session.open).toBeUndefined();
    expect(result).toEqual({ status: "ok", text: "ok · the state root has no structural findings" });
    expect(leaseOf(root)).toBeUndefined();
  });

  it("should treat scope work as the default stream check", () => {
    const session = sessionOn(cleanRoot(), "session-a");

    expect(stateStream(session, { action: "check", scope: "work", stream: WORK })).toEqual({ status: "ok", text: `ok · ${WORK} has no structural findings` });
    expect(stateStream(session, { action: "check", scope: "work", stream: WORK })).toEqual(stateStream(session, { action: "check", stream: WORK }));
    expect(stateStream(session, { action: "check", scope: "work" }).status).toBe("refused");
  });

  it("should reply under the state scope as it does under the work scope, naming each finding's stream", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");
    const [header, ...lines] = stateStream(session, { action: "check", scope: "state" }).text.split("\n");
    const [workHeader, ...workLines] = stateStream(session, { action: "check", stream: WORK }).text.split("\n");

    expect(header).toMatch(/^the state root has \d+ structural finding\(s\)$/);
    expect(workHeader).toMatch(new RegExp(`^${WORK} has \\d+ structural finding\\(s\\)$`));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => new RegExp(`^(error|warning|info): \\[${WORK}\\] [a-z_-]+: `).test(line))).toBe(true);
    expect(lines.map((line) => line.replace(`[${WORK}] `, ""))).toEqual(expect.arrayContaining(workLines));
  });

  it("should leave the state unchanged when it checks either scope", () => {
    const tree = createStateTree();
    const paths = ["overview.mdcx", `works/${WORK}/state.mdcx`, `works/${WORK}/state/journal.mdcx`];
    const before = paths.map((path) => tree.read(path));
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "check", scope: "state" });
    stateStream(session, { action: "check", stream: WORK });

    expect(paths.map((path) => tree.read(path))).toEqual(before);
    expect(leaseOf(tree.root)).toBeUndefined();
  });

  it("should refuse an unknown scope and a state scope that names a stream", () => {
    const session = sessionOn(createStateTree().root, "session-a");

    expect(stateStream(session, { action: "check", scope: "everything" as never })).toEqual({ status: "refused", text: "refused · check scope is 'work' or 'state', not 'everything'" });
    expect(stateStream(session, { action: "check", scope: "state", stream: WORK })).toEqual({ status: "refused", text: "refused · check scope state takes no stream" });
  });

  it("should fail a state scope whose root cannot be diagnosed", () => {
    const missing = join(createStateTree().root, "no-such-root");

    expect(stateStream(sessionOn(missing, "session-a"), { action: "check", scope: "state" }).status).toBe("failed");
  });

  it("should let a subagent check both scopes and still refuse a write", () => {
    const subagent = sessionOn(cleanRoot(), "sub-1", { role: "subagent" });

    expect(stateStream(subagent, { action: "check", scope: "state" })).toEqual({ status: "ok", text: "ok · the state root has no structural findings" });
    expect(stateStream(subagent, { action: "check", scope: "work", stream: WORK })).toEqual({ status: "ok", text: `ok · ${WORK} has no structural findings` });
    expect(stateStream(subagent, { action: "lease", stream: WORK, op: "ensure" }).status).toBe("refused");
  });
});

/** these specs run `state-write` and the approval helper as processes, which a loaded full run slows past the default timeout */
describe("fn:stateStream archive", { timeout: 30_000 }, () => {
  const source = (tree: { read: (path: string) => string }) => tree.read(`works/${WORK}/state.mdcx`);

  /** publishes the stream's retrospective and indexes it, which the archive gate requires */
  const publish = (tree: { write: (path: string, text: string) => void }) => {
    const path = `journals/essential/2026-12-06-${WORK}.mdcx`;

    tree.write(path, example("retrospective").replaceAll("state-lease", WORK));
    tree.write("journals.mdcx", `${example("journals")}\n:: state:journal-entry {domain: essential, completed: 2026-12-06T09:00:00Z, path: ${path}, summary: Done.} #journal-2026-12-06-${WORK}\n  Done.\n`);
  };

  it("should move a landed stream to archive, release the lease, and forget it as the open stream", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    publish(tree);
    stateStream(session, { action: "open", stream: WORK });

    const result = stateStream(session, { action: "archive" });

    expect(result.status).toBe("ok");
    expect(result.text).toContain(`moved works/${WORK}/ to archive/${WORK}/`);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(false);
    expect(existsSync(join(tree.root, "archive", WORK, "state.mdcx"))).toBe(true);
    expect(existsSync(join(tree.root, "archive", WORK, "lease.json"))).toBe(false);
    expect(session.open).toBeUndefined();
  });

  it("should keep the lease and move nothing when the move fails, and say what to resend", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    publish(tree);
    stateStream(session, { action: "open", stream: WORK });
    writeFileSync(join(tree.root, "archive"), "not a directory");

    const result = stateStream(session, { action: "archive" });

    expect(result.status).toBe("failed");
    expect(result.text).toContain("nothing moved and the lease is kept");
    expect(result.text).toContain("resend archive");
    expect(existsSync(join(tree.root, "works", WORK, "state.mdcx"))).toBe(true);
    expect(leaseOf(tree.root)?.owner_session).toBe("session-a");
    expect(session.open).toBe(WORK);
  });

  it("should report partial when the archived directory's lease cannot be removed", () => {
    const tree = createStateTree();
    const archived = join(tree.root, "archive", WORK, "lease.json");
    const work = join(tree.root, "works", WORK);
    let swapped = false;
    const session = newStreamSession(tree.root, {
      runtime: "session-a",
      caller: { role: "main" },
      clock: () => {
        // once the directory has moved, another holder takes the archived lease
        if (!swapped && !existsSync(work) && existsSync(archived)) {
          swapped = true;
          writeFileSync(archived, JSON.stringify({ ...JSON.parse(readFileSync(archived, "utf8")), token_sha256: "0".repeat(64) }));
        }

        return NOW;
      },
    });

    publish(tree);
    stateStream(session, { action: "open", stream: WORK });

    const result = stateStream(session, { action: "archive" });

    expect(result.status).toBe("partial");
    expect(result.text).toContain("could not be removed");
    expect(existsSync(join(tree.root, "archive", WORK, "state.mdcx"))).toBe(true);
    expect(existsSync(archived)).toBe(true);
  });

  it("should refuse a completedAt that is not a date", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    publish(tree);
    stateStream(session, { action: "open", stream: WORK });
    tree.write(`works/${WORK}/state.mdcx`, source(tree).replace(/completedAt: [^,}]+/, "completedAt: soon"));

    const result = stateStream(session, { action: "archive" });

    expect(result.status).toBe("refused");
    expect(result.text).toMatch(/not a date|does not parse/);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(true);
  });

  it("should not take a journal entry that merely mentions the retrospective's path as its index entry", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");
    const path = `journals/essential/2026-12-06-${WORK}.mdcx`;

    publish(tree);
    tree.write("journals.mdcx", `${example("journals")}\n:: state:journal-entry {domain: essential, completed: 2026-12-06T09:00:00Z, path: journals/essential/2026-12-06-other-work.mdcx, summary: Mentions ${path} in passing.} #journal-2026-12-06-other-work\n  Done.\n`);
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain(`journals.mdcx has no entry for ${WORK}'s detailed retrospective`);
  });

  it("should archive through the indexed retrospective, past the parked one its completion replaced", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    publish(tree);
    tree.write(`journals/essential/2026-11-20-${WORK}.mdcx`, example("retrospective").replaceAll("state-lease", WORK).replace("completed: 2026-12-01T09:00:00Z", "completed: 2026-11-20T09:00:00Z\noutcome: parked"));
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).status).toBe("ok");
    expect(existsSync(join(tree.root, "archive", WORK, "state.mdcx"))).toBe(true);
  });

  it.each([
    ["only its parked retrospective", (tree: StateTree, path: string) => tree.write("journals.mdcx", tree.read("journals.mdcx").replace(`completed: 2026-12-06T09:00:00Z, path: ${path}`, `completed: 2026-12-06T09:00:00Z, outcome: parked, path: ${path}`)), "parked retrospective"],
    ["a retrospective that is missing", (tree: StateTree, path: string) => rmSync(join(tree.root, path)), "which is missing"],
    ["a retrospective that does not parse", (tree: StateTree, path: string) => tree.write(path, "---\nkind: state\n"), "does not parse"],
  ])("should refuse to archive a completed stream whose index entry names %s", (_name, damage, gap) => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    publish(tree);
    damage(tree, `journals/essential/2026-12-06-${WORK}.mdcx`);
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    const result = stateStream(session, { action: "archive", stream: WORK });

    expect([result.status, result.text]).toEqual(["refused", expect.stringContaining(gap)]);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(true);
  });

  it("should refuse until the retrospective is published and indexed, and until a coding pull request is merged", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain(`retrospective publication: journals.mdcx has no entry for ${WORK}'s detailed retrospective`);

    publish(tree);
    tree.write("journals.mdcx", example("journals"));

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain("journals.mdcx has no entry for");

    publish(tree);
    tree.write(`works/${WORK}/state.mdcx`, source(tree).replace("status: merged, mergedRevision: 9e94cf12", "status: open"));

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain("landing evidence: pull request #219 is open, not merged");
    expect(existsSync(join(tree.root, "works", WORK))).toBe(true);
  });

  it("should refuse a completion that only quotes a legacy file", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    tree.write(`works/${WORK}/state.mdcx`, source(tree).replace(/:: state:completion \{[^\n]*\} #completion/, ":: state:completion {state: legacy, quote: Done, origin: {source: {uri: goal.md, hash: 5596c495b00170965ba914e63ae221fd1099704c9d0539f00263dfe2cdd64585}, migratedAt: 2026-12-04T09:00:00Z}} #completion"));
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain("landing evidence");
  });

  it("should refuse a stream that is not completed", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    tree.write(`works/${WORK}/state.mdcx`, source(tree).replace("phase: completed", "phase: working"));
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toBe(`refused · ${WORK} is working; only a completed stream archives, and completion needs landing evidence`);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(true);
  });

  it("should wait three days after landing", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    const result = stateStream(session, { action: "archive", stream: WORK }, { now: () => new Date("2026-12-07T09:00:00Z") });

    expect(result.text).toBe(`refused · ${WORK} landed 1.0 days ago; it rests 3 days in works/ first`);
  });

  it("should not archive a stream blocked on a named question", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    tree.write(`works/${WORK}/state.mdcx`, source(tree).replace("phase: completed", "phase: completed\nblockedOn: Legal review"));
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toContain("blocked on 'Legal review'");
  });

  it("should refuse while another session holds the lease, over an existing archive, and for an unknown stream", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");
    const other = sessionOn(tree.root, "session-b");

    publish(tree);
    stateStream(other, { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "archive", stream: WORK }).status).toBe("lease_lost");

    stateStream(other, { action: "lease", stream: WORK, op: "release" });
    mkdirSync(join(tree.root, "archive", WORK), { recursive: true });

    expect(stateStream(session, { action: "archive", stream: WORK }).text).toBe(`refused · archive/${WORK} already exists`);
    expect(leaseOf(tree.root)).toBeUndefined();
    expect(stateStream(session, { action: "archive", stream: "no-such" }).status).toBe("not_found");
  });
});

/** each publication decodes and checks every document it writes, which a loaded full run slows past the default timeout */
describe("fn:stateStream publish", { timeout: 90_000 }, () => {
  const retrospective = example("retrospective").replaceAll("state-lease", WORK);
  const target = `journals/essential/2026-12-01-${WORK}.mdcx`;
  const written = [target, "journals.mdcx", "overview.mdcx"];
  const wroteLines = (text: string) => text.split("\n").filter((line) => line.startsWith("wrote "));

  /** a writer that applies the documents it is given and refuses every other write, removal, and restore with the given status */
  const writing = (tree: { write: (path: string, text: string) => void }, applies: readonly string[], refusal: "lease_lost" | "failed"): StreamDeps => ({
    writer: () => (operation) => {
      if ("remove" in operation || "restore" in operation || !applies.includes(operation.path)) return { status: refusal, detail: "refused by the test writer" };

      tree.write(operation.path, operation.content);

      return { status: "written" };
    },
  });

  it("should publish a retrospective given as text, listing every file it wrote", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "open", stream: WORK });

    const result = stateStream(session, { action: "publish", stream: WORK, retrospective });

    expect(result.status).toBe("ok");
    expect(wroteLines(result.text)).toEqual(written.map((path) => `wrote ${path}`));
    expect(tree.read(target)).toBe(retrospective);
    expect(tree.read("journals.mdcx")).toContain(`#journal-2026-12-01-${WORK}`);
    expect(tree.read("overview.mdcx")).toContain(`landed-${WORK}`);
    expect(result.text).not.toMatch(TOKEN_SHAPE);
  });

  it("should publish the same retrospective given as the absolute path of a file", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");
    const directory = mkdtempSync(join(tmpdir(), "retrospective-"));
    const file = join(directory, "retrospective.mdcx");

    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(file, retrospective);
    stateStream(session, { action: "open", stream: WORK });

    const result = stateStream(session, { action: "publish", retrospective: file });

    expect(result.status).toBe("ok");
    expect(wroteLines(result.text)).toEqual(written.map((path) => `wrote ${path}`));
    expect(tree.read(target)).toBe(retrospective);
  });

  it("should write nothing when the same retrospective is sent again", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");
    const writes: string[] = [];
    const deps: StreamDeps = {
      writer: (work, token) => {
        const apply = stateWriter(work, token);

        return (operation) => {
          writes.push(operation.path);

          return apply(operation);
        };
      },
    };

    stateStream(session, { action: "open", stream: WORK });
    stateStream(session, { action: "publish", stream: WORK, retrospective }, deps);

    const again = stateStream(session, { action: "publish", stream: WORK, retrospective }, deps);

    expect(again).toMatchObject({ status: "ok", unchanged: true });
    expect(wroteLines(again.text)).toEqual([]);
    expect(writes).toEqual(written);
  });

  it("should refuse a stream that is not completed, writing nothing", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    tree.write(`works/${WORK}/state.mdcx`, tree.read(`works/${WORK}/state.mdcx`).replace("phase: completed", "phase: working"));
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    const result = stateStream(session, { action: "publish", stream: WORK, retrospective });

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining("workstream phase must be completed") });
    expect(wroteLines(result.text)).toEqual([]);
    expect(existsSync(join(tree.root, target))).toBe(false);
  });

  it("should name the files already written when the lease is lost on a later one", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    const result = stateStream(session, { action: "publish", stream: WORK, retrospective }, writing(tree, [target], "lease_lost"));

    expect(result.status).toBe("lease_lost");
    expect(wroteLines(result.text)).toEqual([`wrote ${target}`]);
    expect(result.text).toContain("resend publish");
  });

  it("should name the files a failed write could not restore", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });

    const result = stateStream(session, { action: "publish", stream: WORK, retrospective }, writing(tree, [target, "journals.mdcx"], "failed"));

    expect(result.status).toBe("failed");
    expect(wroteLines(result.text)).toEqual(["wrote journals.mdcx", `wrote ${target}`]);
  });

  it("should answer a legacy stream with the shared legacy_stream status", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });
    rmSync(join(tree.root, "works", WORK, "state.mdcx"));
    writeFileSync(join(tree.root, "works", WORK, "state.md"), "# legacy\n");

    expect(stateStream(session, { action: "publish", stream: WORK, retrospective }).status).toBe("legacy_stream");
  });

  it("should refuse a call without a retrospective or with a line that names no file, and answer for an unknown stream or one another session holds", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    stateStream(sessionOn(tree.root, "session-b"), { action: "lease", stream: WORK, op: "ensure" });

    expect(stateStream(session, { action: "publish", stream: WORK }).text).toBe("refused · publish needs retrospective: the retrospective's text, or the absolute path of the file holding it");
    expect(stateStream(session, { action: "publish", stream: WORK, retrospective: "just one line" }).text).toContain("retrospective is one line, not a retrospective");
    expect(stateStream(session, { action: "publish", stream: WORK, retrospective }).status).toBe("lease_lost");
    expect(stateStream(session, { action: "publish", stream: "no-such", retrospective }).status).toBe("not_found");
    expect(existsSync(join(tree.root, target))).toBe(false);
  });

  it("should refuse a subagent session, which only the main agent's lease may serve", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "sub-1", { role: "subagent" });

    expect(stateStream(session, { action: "publish", stream: WORK, retrospective })).toEqual({
      status: "refused",
      text: "refused · 'publish' writes state, which only the main agent's session may do; return the result to the main agent",
    });
    expect(existsSync(join(tree.root, target))).toBe(false);
  });
});

describe("fn:stateStream doc comment helpers", () => {
  it("should write a file the tree helper can read back", () => {
    const tree = createStateTree();

    writeFileSync(join(tree.root, "probe.txt"), "x");

    expect(tree.read("probe.txt")).toBe("x");
  });
});

describe("fn:stateStream refusals and lease recovery", { timeout: 30_000 }, () => {
  /** a corrupt lease file last changed this many seconds ago */
  const corrupt = (root: string, ageSeconds: number): void => {
    const path = join(root, "works", WORK, "lease.json");

    writeFileSync(path, "{ not json");
    utimesSync(path, Date.now() / 1000 - ageSeconds, Date.now() / 1000 - ageSeconds);
  };

  it("should refuse an invalid Work ID and an unknown action", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    expect(stateStream(session, { action: "open", stream: "Bad_Id" }).text).toContain("is not a Work ID");
    expect(stateStream(session, { action: "nope" as never, stream: WORK }).text).toContain("unknown action 'nope'");
  });

  it("should never take a lease through renew or release", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root, "session-a");

    expect(stateStream(session, { action: "lease", stream: WORK, op: "renew", takeover: true }).text).toContain("never takes a lease");
    expect(stateStream(session, { action: "lease", stream: WORK, op: "release", takeover: true }).status).toBe("refused");
  });

  it("should replace a corrupt lease older than a lease lifetime on takeover, journaling its hash and size and never its bytes", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    corrupt(tree.root, 3600);

    const result = stateStream(session, { action: "open", stream: WORK, takeover: true });

    expect(result.status).toBe("ok");
    expect(result.text).toContain("replaced an unreadable lease.json (sha256 ");
    expect(tree.read(`works/${WORK}/state/journal.mdcx`)).toContain("replaced an unreadable lease.json");
    expect(tree.read(`works/${WORK}/state/journal.mdcx`)).not.toContain("not json");
  });

  it("should send a corrupt lease changed within a lifetime to the doctor, and a stale one to takeover", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    corrupt(tree.root, 30);

    const recent = stateStream(session, { action: "open", stream: WORK, takeover: true });

    expect(recent.status).toBe("failed");
    expect(recent.text).toContain("essential:doctor");
    expect(readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8")).toBe("{ not json");
    expect(stateStream(session, { action: "open", stream: WORK }).text).toContain("takeover: true");
  });

  it("should give a restarted server its own session's lease back once the old process is gone and its heartbeat is stale", () => {
    const tree = createStateTree();

    stateStream(liveOn(tree.root, "session-a"), { action: "lease", stream: WORK, op: "ensure" });
    orphan(tree.root, 120);

    const opened = stateStream(liveOn(tree.root, "session-a"), { action: "open", stream: WORK });

    expect(opened.status).toBe("ok");
    expect(opened.text).toContain("took back this session's own lease after a server restart");
    expect(tree.read(`works/${WORK}/state/journal.mdcx`)).toContain("took back this session's own lease");
  });

  it.each<StreamInput>([
    { action: "handover", summary: "Paused." },
    { action: "publish", retrospective: example("retrospective").replaceAll("state-lease", WORK) },
  ])("should take a free lease for $action", (input) => {
    const tree = createStateTree();

    expect(stateStream(liveOn(tree.root, "session-a"), { ...input, stream: WORK }).status).toBe("ok");
  });

  it("should mark a lease as taken only for the update that took it", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");
    const grants: LeaseGrant[] = [];
    const update = (): ReturnType<typeof updateUnderLease> =>
      updateUnderLease(session, (lease) => {
        grants.push(lease.status(WORK), lease.renew(WORK));

        return { status: "ok", text: "ok" };
      });

    update();
    update();

    expect(grants.map((grant) => grant.status === "held" && grant.isTaken === true)).toEqual([true, true, false, false]);
  });

  it("should journal a lease it took back even when the update then throws", () => {
    const tree = createStateTree();

    stateStream(liveOn(tree.root, "session-a"), { action: "lease", stream: WORK, op: "ensure" });
    orphan(tree.root, 120);

    const update = () =>
      updateUnderLease(liveOn(tree.root, "session-a"), (lease) => {
        lease.status(WORK);

        throw new Error("the disk is gone");
      });

    expect(update).toThrow("the disk is gone");
    expect(tree.read(`works/${WORK}/state/journal.mdcx`)).toContain("took back this session's own lease");
  });

  it("should leave the lease to the old server, asked to take it over or not, while that server may still be writing", () => {
    const tree = createStateTree();

    stateStream(liveOn(tree.root, "session-a"), { action: "lease", stream: WORK, op: "ensure" });

    const left = orphan(tree.root, 5);

    for (const takeover of [undefined, true]) {
      const refused = stateStream(liveOn(tree.root, "session-a"), { action: "open", stream: WORK, takeover });

      expect(refused.status).toBe("lease_lost");
      expect(refused.text).toContain("if this server restarted, resend the same call");
    }

    expect(readFileSync(join(tree.root, "works", WORK, "lease.json"), "utf8")).toBe(left);
  });

  it("should not reclaim a live lease of another session even when its process is gone", () => {
    const tree = createStateTree();

    stateStream(liveOn(tree.root, "session-a"), { action: "lease", stream: WORK, op: "ensure" });
    orphan(tree.root, 120);

    expect(stateStream(liveOn(tree.root, "session-b"), { action: "open", stream: WORK }).status).toBe("lease_lost");

    const result = stateStream(liveOn(tree.root, "session-b"), { action: "open", stream: WORK, takeover: true });

    expect(result.status).toBe("lease_lost");
    expect(result.text).toContain("takeover is allowed only when the holder's lease has expired");
  });

  it("should carry the worst read status in resume and status, not always ok", () => {
    const tree = createStateTree();
    const session = liveOn(tree.root, "session-a");

    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });
    rmSync(join(tree.root, "works", WORK, "state.mdcx"));
    tree.write(`works/${WORK}/state.md`, "# State\n\nLegacy.\n");

    expect(stateStream(session, { action: "status", stream: WORK }).status).toBe("legacy_stream");
    expect(stateStream(session, { action: "resume", stream: WORK }).status).toBe("legacy_stream");
  });
});
