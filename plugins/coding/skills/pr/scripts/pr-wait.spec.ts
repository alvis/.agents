import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { acquireLock, Evaluator, GitHubReader, parseTarget } from "./pr-wait.ts";

import type { CheckEntry } from "../../../scripts/gh/checks.ts";
import type { ApiCall, Memory, Probe, Snapshot, Until } from "./pr-wait.ts";

const HEAD = "abcdef1234567890";
const PROBE: Probe = {
  overlap: async () => ["src/a.ts"],
  behind: async () => "",
};

function check(name: string, bucket: CheckEntry["bucket"]): [string, CheckEntry] {
  return [name, { name, bucket, state: bucket.toUpperCase(), link: `https://ci/${name}`, startedAt: null, completedAt: null }];
}

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    url: "https://github.com/o/r/pull/7",
    state: "open",
    head: HEAD,
    base: "main",
    baseOid: "base0000000",
    body: "body",
    mergeState: "CLEAN",
    checks: new Map([check("test", "pass")]),
    comments: [],
    reviews: [],
    inline: [],
    threads: [],
    ...overrides,
  };
}

function evaluator(until: Until, memory: Memory | null = null, required: string[] = []): Evaluator {
  return new Evaluator({ pr: 7, until, required: new Set(required), memory, probe: PROBE });
}

const human = { login: "alice", bot: false };

describe("pr-wait evaluator", () => {
  it("should record existing activity as a baseline and report only later activity once", async () => {
    const watcher = evaluator("any-change");
    const old = { id: 1, author: human, body: "old", url: "u1" };
    const fresh = { id: 2, author: human, body: "please rename", url: "u2" };

    expect(await watcher.poll(snapshot({ comments: [old] }))).toEqual({ lines: [], exit: null });
    expect(await watcher.poll(snapshot({ comments: [old, fresh] }))).toEqual({
      lines: ["#7 comment from alice: please rename u2"],
      exit: 0,
    });
    expect(await watcher.poll(snapshot({ comments: [old, fresh] }))).toEqual({ lines: [], exit: null });
  });

  it("should replay activity that arrived while no watcher ran", async () => {
    const first = evaluator("any-change");
    await first.poll(snapshot());
    const restarted = evaluator("any-change", first.memory());

    const outcome = await restarted.poll(
      snapshot({ reviews: [{ id: 9, author: human, body: "", url: "r9", state: "APPROVED", commit: HEAD }] }),
    );

    expect(outcome).toEqual({ lines: ["#7 review from alice (approved):  r9"], exit: 0 });
  });

  it("should report the maintainer's own comments and ignore status bots'", async () => {
    const watcher = evaluator("any-change", evaluator("any-change").memory());
    const comments = [
      { id: 1, author: { login: "agent", bot: false }, body: "please also cover forks", url: "u1" },
      { id: 2, author: { login: "vercel[bot]", bot: true }, body: "deployed", url: "u2" },
    ];

    expect((await watcher.poll(snapshot({ comments }))).lines).toEqual(["#7 comment from agent: please also cover forks u1"]);
  });

  it("should report each review republished into a self-authored conversation review but not its CI updates", async () => {
    const watcher = evaluator("any-change", evaluator("any-change").memory());
    const author = { login: "agent", bot: false };
    const marker = (digest: string): string => `<!-- independent-review ${"a".repeat(40)} ${"b".repeat(40)} ${digest.repeat(64)} -->`;
    const review = (status: string, digest: string) => ({ id: 5, author, body: `📌\n\n${status}\n\n${marker(digest)}`, url: "u5" });
    // checks stay pending so their completion cannot add a line between the review events
    const checks = new Map([check("test", "pending")]);

    const posted = await watcher.poll(snapshot({ checks, comments: [review("❌ Changes requested.", "1")] }));
    const ciUpdate = await watcher.poll(snapshot({ checks, comments: [review("❌ Changes requested, CI failed.", "1")] }));
    const replaced = await watcher.poll(snapshot({ checks, comments: [review("✅ Passed.", "2")] }));

    expect([posted.lines, ciUpdate.lines, replaced.lines]).toEqual([
      ["#7 review from agent (conversation): 📌 ❌ Changes requested. u5"],
      [],
      ["#7 review from agent (conversation): 📌 ✅ Passed. u5"],
    ]);
  });

  it("should report a reported review again once it is dismissed", async () => {
    const watcher = evaluator("any-change", evaluator("any-change").memory());
    const review = { id: 9, author: human, body: "", url: "r9", state: "CHANGES_REQUESTED", commit: HEAD };

    await watcher.poll(snapshot({ reviews: [review] }));
    const outcome = await watcher.poll(snapshot({ reviews: [{ ...review, state: "DISMISSED" }] }));

    expect(outcome.lines).toContain("#7 review from alice (dismissed):  r9");
  });

  it("should report checks finishing again when a rerun on the same head changes their result", async () => {
    const watcher = evaluator("any-change", evaluator("any-change").memory(), ["test"]);
    const failed = snapshot({ checks: new Map([check("test", "fail")]) });
    await watcher.poll(failed);
    expect((await watcher.poll(failed)).lines).toEqual([expect.stringMatching(/^#7 checks finished on abcdef1: 1 fail/u)]);

    await watcher.poll(snapshot());
    const outcome = await watcher.poll(snapshot());

    expect(outcome).toEqual({ lines: [expect.stringMatching(/^#7 checks finished on abcdef1: 1 pass/u)], exit: 0 });
  });

  it("should distinguish a new inline thread from a reply", async () => {
    const watcher = evaluator("green", evaluator("green").memory());
    const inline = [
      { id: 1, author: human, body: "why?", url: "t1", replyTo: null, path: "a.ts", line: 3 },
      { id: 2, author: { login: "bob", bot: false }, body: "agreed", url: "t2", replyTo: 1, path: "a.ts", line: 3 },
    ];

    expect((await watcher.poll(snapshot({ inline }))).lines).toEqual([
      "#7 new thread from alice on a.ts:3: why? t1",
      "#7 thread reply from bob on a.ts:3: agreed t2",
    ]);
  });

  it("should exit 1 with the link when a required check fails", async () => {
    const watcher = evaluator("green", null, ["test"]);

    const outcome = await watcher.poll(snapshot({ checks: new Map([check("test", "fail")]) }));

    expect(outcome).toEqual({ lines: ["#7 required check failed: test https://ci/test"], exit: 1 });
  });

  it("should treat a required check that has not started as pending", async () => {
    const watcher = evaluator("green", null, ["test", "lint"]);

    await watcher.poll(snapshot());

    expect((await watcher.poll(snapshot())).exit).toBeNull();
  });

  it("should call green only after two identical polls", async () => {
    const watcher = evaluator("green");

    expect((await watcher.poll(snapshot())).exit).toBeNull();
    expect(await watcher.poll(snapshot())).toEqual({
      lines: ["#7 green on abcdef1: 1 pass; no Greptile or Macroscope yet; 0 unresolved threads; merge state CLEAN"],
      exit: 0,
    });
  });

  it("should hold ready until a gating bot reviews the head and every thread resolves", async () => {
    const watcher = evaluator("ready", evaluator("ready").memory());
    const greptile = { id: 5, author: { login: "greptile-apps[bot]", bot: true }, body: "", url: "g5", state: "COMMENTED", commit: HEAD };
    const inline = [{ id: 3, author: greptile.author, body: "bug", url: "t3", replyTo: null, path: "a.ts", line: 1 }];

    await watcher.poll(snapshot());
    expect((await watcher.poll(snapshot())).exit).toBeNull();
    const blocked = await watcher.poll(snapshot({ reviews: [greptile], inline, threads: [{ commentIds: [3], resolved: false }] }));
    expect(blocked.exit).toBe(1);
    expect(blocked.lines.at(-1)).toBe("#7 blocked by 1 unresolved threads on abcdef1: t3");

    const ready = await watcher.poll(snapshot({ reviews: [greptile], inline, threads: [{ commentIds: [3], resolved: true }] }));
    expect(ready.exit).toBe(0);
    expect(ready.lines.at(-1)).toMatch(/^#7 ready on abcdef1: .*greptile done/u);
  });

  it("should never wait for CodeRabbit", async () => {
    const watcher = evaluator("ready");
    const checks = new Map([check("test", "pass"), check("CodeRabbit", "pending")]);

    await watcher.poll(snapshot({ checks }));

    expect((await watcher.poll(snapshot({ checks }))).exit).toBeNull();
    expect((await evaluator("green").poll(snapshot({ checks }))).exit).toBeNull();
  });

  it("should exit 1 when the branch conflicts and report merge and close outcomes", async () => {
    expect(await evaluator("green").poll(snapshot({ mergeState: "DIRTY" }))).toEqual({
      lines: ["#7 merge state is DIRTY: the branch conflicts with main, rebase it"],
      exit: 1,
    });
    expect((await evaluator("any-change").poll(snapshot({ state: "merged" }))).exit).toBe(0);
    expect((await evaluator("any-change").poll(snapshot({ state: "closed" }))).exit).toBe(1);
  });

  it("should report base commits that touch this PR's files and description edits", async () => {
    const watcher = evaluator("any-change");
    await watcher.poll(snapshot());

    const outcome = await watcher.poll(snapshot({ baseOid: "base1111111", body: "edited" }));

    expect(outcome.lines).toEqual([
      "#7 main moved to base111 and touches files in this PR: src/a.ts",
      "#7 description edited: https://github.com/o/r/pull/7",
    ]);
  });
});

describe("pr-wait arguments", () => {
  it("should exit 2 on a missing, malformed, or unsupported argument", async () => {
    expect(await parseTarget([], {})).toBe(2);
    expect(await parseTarget(["main"], {})).toBe(2);
    expect(await parseTarget(["7", "--repo", "o/r", "--until", "forever"], {})).toBe(2);
  });
});

describe("pr-wait lock", () => {
  it("should refuse a second watcher while the first listens and replace a socket nobody holds", async () => {
    const root = mkdtempSync(join(tmpdir(), "pr-wait-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const held = join(root, "held.sock");
    const stale = join(root, "stale.sock");
    writeFileSync(stale, "");

    expect(await acquireLock(held)).toBeNull();
    expect(await acquireLock(held)).toBe(process.pid);
    expect(Number.isNaN(await acquireLock(join(root, "missing", "x.sock")).catch(() => Number.NaN))).toBe(true);
    expect(await acquireLock(stale)).toBeNull();
  });
});

describe("pr-wait reader", () => {
  const repository = { host: "github.com", owner: "o", repo: "r" };

  function reader(responses: Record<string, unknown>, threads = false): GitHubReader {
    const call: ApiCall = async <T>(path: string): Promise<T> => {
      const key = path.replace(/\?.*$/u, "");
      if (!(key in responses)) throw new Error(`gh: Not Found (HTTP 404) ${key}`);
      return responses[key] as T;
    };
    const gh = (): unknown => [{ comment_ids: [30], resolved: false, outdated: false, path: "a.ts", line: 4 }];
    return new GitHubReader({ repository, pr: 7, route: "rest", threads, call, gh });
  }

  const root = "repos/o/r";

  it.each(["any-change", "green", "ready"] as const)("should read rules only for merge gates when watching until %s", async (until) => {
    const paths: string[] = [];
    const call: ApiCall = async <T>(path: string): Promise<T> => {
      paths.push(path);
      return [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }] } }] as T;
    };
    const source = new GitHubReader({ repository, pr: 7, route: "rest", threads: false, call });
    const checks = await source.fetchRequiredChecks("main", until);
    expect(checks).toEqual(new Set(until === "any-change" ? [] : ["build"]));
    expect(paths).toEqual(until === "any-change" ? [] : [`${root}/rules/branches/main`]);
  });

  const open = {
    [`${root}/pulls/7`]: {
      html_url: "https://github.com/o/r/pull/7",
      state: "open",
      merged: false,
      body: null,
      mergeable_state: "behind",
      user: { login: "agent" },
      head: { sha: HEAD },
      base: { ref: "release/1" },
    },
    [`${root}/git/ref/heads/release/1`]: { object: { sha: "base0000" } },
    [`${root}/commits/${HEAD}/check-runs`]: [
      { check_runs: [{ name: "test", status: "completed", conclusion: "success" }] },
      { check_runs: [{ name: "test", status: "completed", conclusion: "failure", details_url: "https://ci/2" }] },
    ],
    [`${root}/commits/${HEAD}/status`]: [{ statuses: [{ context: "deploy", state: "pending" }] }],
    [`${root}/issues/7/comments`]: [[{ id: 10, html_url: "c10", body: "hi", user: { login: "vercel[bot]", type: "Bot" } }]],
    [`${root}/pulls/7/reviews`]: [[{ id: 20, html_url: "r20", body: "", state: "APPROVED", commit_id: HEAD, user: null }]],
    [`${root}/pulls/7/comments`]: [
      [{ id: 30, html_url: "t30", body: "x", path: "a.ts", line: null, original_line: 4, user: { login: "alice" } }],
      [{ id: 31, html_url: "t31", body: "y", path: "a.ts", line: 5, in_reply_to_id: 30, user: { login: "bob" } }],
    ],
  };

  it("should map REST payloads onto a snapshot and keep each check's worst run", async () => {
    const snap = await reader(open, true).snapshot();

    expect(snap).toMatchObject({
      state: "open",
      head: HEAD,
      base: "release/1",
      baseOid: "base0000",
      body: "",
      mergeState: "BEHIND",
      comments: [{ id: 10, author: { login: "vercel[bot]", bot: true } }],
      reviews: [{ id: 20, author: { login: "ghost", bot: false }, state: "APPROVED", commit: HEAD }],
      inline: [
        { id: 30, replyTo: null, line: 4 },
        { id: 31, replyTo: 30, line: 5 },
      ],
      threads: [{ commentIds: [30], resolved: false }],
    });
    expect(snap.checks.get("test")).toMatchObject({ bucket: "fail", link: "https://ci/2" });
    expect(snap.checks.get("deploy")?.bucket).toBe("pending");
  });

  it("should skip threads outside ready and tolerate a deleted base branch", async () => {
    const { [`${root}/git/ref/heads/release/1`]: _deleted, ...rest } = open;

    const snap = await reader(rest).snapshot();

    expect(snap.threads).toBeNull();
    expect(snap.baseOid).toBeNull();
  });

  it("should read nothing beyond the PR once it merged", async () => {
    const merged = { [`${root}/pulls/7`]: { ...open[`${root}/pulls/7`], state: "closed", merged: true } };

    expect(await reader(merged, true).snapshot()).toMatchObject({ state: "merged", checks: new Map(), threads: null });
  });
});
