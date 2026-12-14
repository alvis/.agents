import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CALLER_BASE, callerDirectory, callerKey, takeCallerRecord, writeCallerRecord } from "./caller-record.ts";

import type { CallerIdentity } from "./caller-record.ts";

const bases: string[] = [];
const args = { stream: "demo", ops: [{ set: "@phase", to: "working" }] };
const at = new Date("2026-12-14T10:00:00.000Z");
const clock = (offsetMs = 0) => () => new Date(at.getTime() + offsetMs);
const main: CallerIdentity = { role: "main", session: "s-1" };
const subagent: CallerIdentity = { role: "subagent", agent: "leo-engineer", session: "s-1" };

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

/**
 * a scratch base directory
 * @returns its path
 */
function scratch(): string {
  const base = mkdtempSync(join(tmpdir(), "caller-record-"));

  bases.push(base);

  return base;
}

/**
 * a scratch base holding a private, empty record directory
 * @returns the base and the directory
 */
function prepared(): { readonly base: string; readonly directory: string } {
  const base = scratch();

  mkdirSync(callerDirectory(base), { mode: 0o700 });

  return { base, directory: callerDirectory(base) };
}

/**
 * takes the key's records until none is left
 * @param base the base directory
 * @returns the roles taken, in order
 */
function drain(base: string): readonly string[] {
  const roles: string[] = [];

  for (let taken = takeCallerRecord("state_update", args, { base, now: clock(10) }); taken !== undefined; taken = takeCallerRecord("state_update", args, { base, now: clock(10) })) roles.push(taken.role);

  return roles;
}

describe("fn:callerDirectory", () => {
  it("should name the same directory whatever TMPDIR the guard's or the server's environment holds", () => {
    const saved = process.env.TMPDIR;
    const seen: string[] = [];

    try {
      for (const tmp of ["/var/folders/aa/T/", "/private/tmp/other/", undefined]) {
        if (tmp === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = tmp;

        seen.push(callerDirectory());
      }
    } finally {
      // assigning undefined stores the string "undefined", which later files in this worker would read as their temporary directory
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }

    expect(new Set(seen)).toEqual(new Set([callerDirectory(CALLER_BASE)]));
  });
});

describe("fn:callerKey", () => {
  it("should give the same key whatever order the argument keys come in", () => {
    expect(callerKey("state_update", { ops: [{ to: 1, set: "a.b" }], stream: "demo" })).toBe(callerKey("state_update", { stream: "demo", ops: [{ set: "a.b", to: 1 }] }));
  });

  it("should give the same key for the harness's full tool name and the server's short one", () => {
    expect(callerKey("mcp__plugin_essential_state__state_update", args)).toBe(callerKey("state_update", args));
    expect(callerKey("mcp__state__state_update", args)).toBe(callerKey("state_update", args));
  });

  it("should give another key for another tool or other arguments", () => {
    const key = callerKey("state_update", args);

    expect(callerKey("state_stream", args)).not.toBe(key);
    expect(callerKey("state_update", { ...args, dryRun: true })).not.toBe(key);
  });
});

describe("fn:writeCallerRecord", () => {
  it("should create a directory only this user can enter", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, main, { base, now: clock() });

    expect([statSync(callerDirectory(base)).mode & 0o777, readdirSync(callerDirectory(base)).length]).toEqual([0o700, 1]);
  });

  it("should refuse a directory that is a symbolic link", () => {
    const base = scratch();

    mkdirSync(join(base, "elsewhere"), { mode: 0o700 });
    symlinkSync(join(base, "elsewhere"), callerDirectory(base));

    expect(() => writeCallerRecord("state_update", args, main, { base })).toThrow("is not a directory");
    expect(readdirSync(join(base, "elsewhere"))).toEqual([]);
  });

  it("should refuse a directory another user owns", () => {
    const base = scratch();
    const uid = (process.getuid?.() ?? 0) + 1;

    mkdirSync(callerDirectory(base, uid), { mode: 0o700 });

    expect(() => writeCallerRecord("state_update", args, main, { base, uid })).toThrow("belongs to another user");
  });

  it("should refuse a directory other users can enter", () => {
    const base = scratch();

    mkdirSync(callerDirectory(base));
    chmodSync(callerDirectory(base), 0o755);

    expect(() => writeCallerRecord("state_update", args, main, { base })).toThrow("open to other users");
  });

  it.each([
    ["an empty tool use id", { role: "main", session: "s-1", toolUseId: "" }, "tool use id is empty"],
    ["an agent that is not a slug", { role: "subagent", agent: "../x", session: "s-1" }, "is not a slug"],
    ["a role other than main or subagent", { role: "admin", session: "s-1" }, "must be main or subagent"],
    ["an empty session", { role: "main", session: "" }, "session is empty"],
  ])("should refuse %s", (_, caller, message) => {
    expect(() => writeCallerRecord("state_update", args, caller as CallerIdentity, { base: scratch() })).toThrow(message);
  });
});

describe("fn:takeCallerRecord", () => {
  it("should return the record once and then nothing", () => {
    const base = scratch();

    writeCallerRecord("mcp__plugin_essential_state__state_update", { stream: "demo", ops: args.ops }, subagent, { base, now: clock() });

    expect(takeCallerRecord("state_update", { ops: args.ops, stream: "demo" }, { base, now: clock(1_000) })).toEqual({ ...subagent, at: at.toISOString() });
    expect(takeCallerRecord("state_update", args, { base, now: clock(1_000) })).toBeUndefined();
  });

  it("should ignore and remove a record older than a minute", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, main, { base, now: clock() });

    expect(takeCallerRecord("state_update", args, { base, now: clock(60_001) })).toBeUndefined();
    expect(readdirSync(callerDirectory(base))).toEqual([]);
  });

  it("should ignore and remove a record dated more than five seconds ahead", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, main, { base, now: clock(5_001) });

    expect(takeCallerRecord("state_update", args, { base, now: clock() })).toBeUndefined();
    expect(readdirSync(callerDirectory(base))).toEqual([]);
  });

  it("should sweep expired records of other keys and abandoned staging files", () => {
    const { base, directory } = prepared();

    writeCallerRecord("state_stream", args, main, { base, now: clock() });
    writeFileSync(join(directory, `.${callerKey("state_find", args)}.000000000000001.abcd.tmp`), "{}");
    writeFileSync(join(directory, ".unstamped.tmp"), "{}");
    writeCallerRecord("state_find", args, main, { base, now: clock(60_000) });

    takeCallerRecord("state_update", args, { base, now: clock(60_001) });

    expect(readdirSync(directory).map((name) => name.split(".")[0])).toEqual([callerKey("state_find", args)]);
  });

  it("should sweep a staging file dated ahead of the clock by more than the skew", () => {
    const { base, directory } = prepared();

    writeFileSync(join(directory, `.${callerKey("state_find", args)}.${String(at.getTime() + 5_001).padStart(15, "0")}.abcd.tmp`), "{}");
    takeCallerRecord("state_update", args, { base, now: clock() });

    expect(readdirSync(directory)).toEqual([]);
  });

  it("should sweep a record that is JSON null, and a FIFO without hanging", () => {
    const { base, directory } = prepared();

    writeFileSync(join(directory, `${callerKey("state_stream", args)}.000000000000001.abcd.json`), "null");
    spawnSync("mkfifo", [join(directory, `${callerKey("state_stream", args)}.000000000000002.abcd.json`)]);
    takeCallerRecord("state_update", args, { base, now: clock() });

    expect(readdirSync(directory)).toEqual([]);
  });

  it("should keep a staging file younger than a record may live", () => {
    const { base, directory } = prepared();
    const staging = `.${callerKey("state_find", args)}.${String(at.getTime()).padStart(15, "0")}.abcd.tmp`;

    writeFileSync(join(directory, staging), "{}");
    takeCallerRecord("state_update", args, { base, now: clock(1_000) });

    expect(readdirSync(directory)).toEqual([staging]);
  });

  it("should leave a record of another call pending", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, main, { base, now: clock() });

    expect(takeCallerRecord("state_stream", args, { base, now: clock() })).toBeUndefined();
    expect(takeCallerRecord("state_update", args, { base, now: clock() })?.role).toBe("main");
  });

  it("should leave a live record it cannot read for its owner when another call's take sweeps", () => {
    const { base, directory } = prepared();

    writeCallerRecord("state_stream", args, main, { base, now: clock() });

    const [live] = readdirSync(directory);

    chmodSync(join(directory, String(live)), 0o000);

    try {
      takeCallerRecord("state_update", args, { base, now: clock(10) });

      expect(readdirSync(directory)).toEqual([live]);
    } finally {
      chmodSync(join(directory, String(live)), 0o600);
    }
  });

  it.each([
    ["a symbolic link", (path: string, base: string) => symlinkSync(join(base, "decoy.json"), path)],
    ["malformed JSON", (path: string) => writeFileSync(path, "{")],
    ["a record that fails validation", (path: string) => writeFileSync(path, JSON.stringify({ role: "admin", session: "s-1", at: at.toISOString() }))],
  ] as const)("should delete %s when another call's take sweeps", (_, plant) => {
    const { base, directory } = prepared();

    writeFileSync(join(base, "decoy.json"), JSON.stringify({ ...main, at: at.toISOString() }));
    plant(join(directory, `${callerKey("state_stream", args)}.000000000000001.abcd.json`), base);
    takeCallerRecord("state_update", args, { base, now: clock(10) });

    expect(readdirSync(directory)).toEqual([]);
  });

  it("should keep a subagent without an agent slug as a subagent", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, { role: "subagent", session: "s-1" }, { base, now: clock() });

    expect(takeCallerRecord("state_update", args, { base, now: clock(10) })).toEqual({ role: "subagent", session: "s-1", at: at.toISOString() });
  });

  it("should take only the record carrying the call's tool-use id", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, { ...subagent, toolUseId: "toolu_sub" }, { base, now: clock() });
    writeCallerRecord("state_update", args, { ...main, toolUseId: "toolu_main" }, { base, now: clock(1) });

    expect([
      takeCallerRecord("state_update", args, { base, now: clock(10), toolUseId: "toolu_main" })?.role,
      takeCallerRecord("state_update", args, { base, now: clock(10), toolUseId: "toolu_other" }),
      takeCallerRecord("state_update", args, { base, now: clock(10), toolUseId: "toolu_sub" })?.role,
    ]).toEqual(["main", undefined, "subagent"]);
  });

  it("should not take a record bound to an id for a call with other arguments", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, { ...main, toolUseId: "toolu_main" }, { base, now: clock() });

    expect(takeCallerRecord("state_update", { ...args, dryRun: true }, { base, now: clock(10), toolUseId: "toolu_main" })).toBeUndefined();
  });

  it("should take pending records of one key oldest first", () => {
    const base = scratch();

    writeCallerRecord("state_update", args, main, { base, now: clock() });
    writeCallerRecord("state_update", args, { role: "main", session: "s-2" }, { base, now: clock(5) });

    expect([takeCallerRecord("state_update", args, { base, now: clock(10) })?.session, takeCallerRecord("state_update", args, { base, now: clock(10) })?.session]).toEqual(["s-1", "s-2"]);
  });

  it.each([
    ["main first", [main, subagent]],
    ["subagent first", [subagent, main]],
  ] as const)("should answer subagent to every take while a subagent record of the key is pending, %s", (_, callers) => {
    const base = scratch();

    callers.forEach((caller, index) => writeCallerRecord("state_update", args, caller, { base, now: clock(index) }));

    expect(drain(base)).toEqual(["subagent", "subagent"]);
  });

  it("should ignore a record that is a symbolic link", () => {
    const { base, directory } = prepared();
    const decoy = join(base, "decoy.json");

    writeFileSync(decoy, JSON.stringify({ ...main, at: at.toISOString() }));
    symlinkSync(decoy, join(directory, `${callerKey("state_update", args)}.000000000000001.abcd.json`));

    expect(takeCallerRecord("state_update", args, { base, now: clock() })).toBeUndefined();
  });

  it("should ignore a record that is a directory", () => {
    const { base, directory } = prepared();

    mkdirSync(join(directory, `${callerKey("state_update", args)}.000000000000001.abcd.json`));

    expect(takeCallerRecord("state_update", args, { base, now: clock() })).toBeUndefined();
  });

  it("should find nothing in a directory that is a symbolic link", () => {
    const base = scratch();
    const elsewhere = join(base, "elsewhere");

    mkdirSync(elsewhere, { mode: 0o700 });
    writeCallerRecord("state_update", args, main, { base: elsewhere, now: clock() });
    symlinkSync(callerDirectory(elsewhere), callerDirectory(base));

    expect(takeCallerRecord("state_update", args, { base, now: clock() })).toBeUndefined();
  });

  it.each([
    ["an unknown role", { role: "admin", session: "s-1", at: at.toISOString() }],
    ["no write time", { role: "main", session: "s-1" }],
  ])("should ignore a record with %s", (_, record) => {
    const { base, directory } = prepared();

    writeFileSync(join(directory, `${callerKey("state_update", args)}.000000000000001.abcd.json`), JSON.stringify(record));

    expect(takeCallerRecord("state_update", args, { base, now: clock() })).toBeUndefined();
  });
});
