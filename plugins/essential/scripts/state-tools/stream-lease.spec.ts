import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { claimGuard, GUARD_SECONDS, SessionLeases, TTL_SECONDS } from "./stream-lease.ts";

const roots: string[] = [];
const script = resolve(import.meta.dirname, "..", "state-lease");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * a work directory in a scratch root
 * @returns its absolute path, named `demo`
 */
function workDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "stream-lease-"));

  roots.push(root);
  mkdirSync(join(root, "demo"));

  return join(root, "demo");
}

/**
 * runs the `state-lease` command
 * @param work the work directory
 * @param verb the verb
 * @param args further arguments
 * @returns the exit code and the parsed reply
 */
function cli(work: string, verb: string, ...args: string[]): { readonly code: number; readonly reply: Record<string, any> } {
  const done = spawnSync("/bin/bash", [script, verb, "--work-dir", work, ...args], { encoding: "utf8", env: { ...process.env, ESSENTIAL_LEASE_TOKEN: "" } });

  return { code: done.status ?? 1, reply: JSON.parse(done.stdout) as Record<string, any> };
}

/**
 * reads the lease file
 * @param work the work directory
 * @returns the parsed record
 */
function record(work: string): Record<string, any> {
  return JSON.parse(readFileSync(join(work, "lease.json"), "utf8")) as Record<string, any>;
}

/**
 * rewrites fields of the lease file
 * @param work the work directory
 * @param changes the fields to set
 */
function edit(work: string, changes: Record<string, unknown>): void {
  writeFileSync(join(work, "lease.json"), JSON.stringify({ ...record(work), ...changes }));
}

/**
 * the pid of a process that has exited
 * @returns a pid no process holds
 */
function deadPid(): number {
  return Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
}

const NOW = new Date("2026-12-14T10:00:00Z");
const EPOCH = NOW.getTime() / 1000;

describe("class:SessionLeases one implementation", () => {
  it("should keep every field on renew, state_revision and fields it does not know included", () => {
    const work = workDirectory();
    const leases = new SessionLeases("s1", "pm", () => NOW);

    leases.ensure(work, "demo", 7);
    edit(work, { note: "kept" });

    const renewed = leases.renew(work, "demo");

    expect(renewed.status).toBe("held");
    expect(record(work)).toMatchObject({ state_revision: 7, note: "kept", owner_session: "s1", owner_capability: "pm", acquired_epoch: EPOCH });
  });

  it("should round-trip a lease between the command line and the tool", () => {
    const work = workDirectory();
    const made = cli(work, "acquire", "--capability", "pm", "--session", "s1", "--state-revision", "4");

    expect(made.code).toBe(0);

    const tool = new SessionLeases("s1", "pm");

    tool.adopt("demo", made.reply.token);

    expect(tool.renew(work, "demo").status).toBe("held");
    expect(record(work)).toMatchObject({ state_revision: 4, owner_session: "s1" });
    expect(cli(work, "heartbeat", "--token", made.reply.token).reply.status).toBe("renewed");

    const other = workDirectory();
    const fresh = new SessionLeases("s2", "pm");

    fresh.ensure(other, "demo");

    const token = fresh.reveal("demo") as string;

    expect(cli(other, "status", "--token", token).reply.status).toBe("held");
    expect(cli(other, "release", "--token", token).reply.status).toBe("released");
    expect(readdirSync(other)).toEqual([]);
  });

  it("should refuse to renew an expired lease and revive it only through ensure", () => {
    const work = workDirectory();
    let now = NOW;
    const leases = new SessionLeases("s1", "pm", () => now);

    leases.ensure(work, "demo");
    now = new Date(NOW.getTime() + (TTL_SECONDS + 5) * 1000);

    expect(leases.renew(work, "demo").status).toBe("expired");
    expect(leases.ensure(work, "demo").status).toBe("held");
  });

  it("should not let a renewal overwrite a takeover that holds the guard", () => {
    const work = workDirectory();
    const leases = new SessionLeases("s1", "pm");

    leases.ensure(work, "demo");

    const guard = claimGuard(join(work, ".lease.takeover"));
    const before = readFileSync(join(work, "lease.json"), "utf8");

    expect(leases.renew(work, "demo").status).not.toBe("held");
    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);

    guard?.release();

    expect(leases.renew(work, "demo").status).toBe("held");
  });

  it("should let exactly one caller clear a stale takeover guard", () => {
    const work = workDirectory();
    const path = join(work, ".lease.takeover");

    writeFileSync(path, "1\n");
    utimesSync(path, Date.now() / 1000 - GUARD_SECONDS - 5, Date.now() / 1000 - GUARD_SECONDS - 5);

    const first = claimGuard(path);
    const second = claimGuard(path);

    expect(first).toBeDefined();
    expect(second).toBeUndefined();

    first?.release();

    expect(readdirSync(work)).toEqual([]);
  });

  it("should not remove a guard another caller now holds", () => {
    const work = workDirectory();
    const path = join(work, ".lease.takeover");
    const first = claimGuard(path);

    rmSync(path);

    const second = claimGuard(path);

    first?.release();

    expect(readdirSync(work)).toEqual([".lease.takeover"]);

    second?.release();
  });
});

describe("class:SessionLeases corrupt lease.json", () => {
  const corrupt = (work: string, ageSeconds: number): void => {
    writeFileSync(join(work, "lease.json"), "{ not json");
    utimesSync(join(work, "lease.json"), EPOCH - ageSeconds, EPOCH - ageSeconds);
  };

  it("should replace a corrupt file untouched for a whole lease lifetime and report its hash and size, never its bytes", () => {
    const work = workDirectory();

    corrupt(work, TTL_SECONDS + 10);

    const outcome = new SessionLeases("s2", "pm", () => NOW).takeover(work, "demo");

    expect(outcome).toMatchObject({ status: "held", kind: "corrupt", replaced: { sha256: createHash("sha256").update("{ not json").digest("hex"), size: 10 } });
    expect(JSON.stringify(outcome)).not.toContain("not json");
    expect(record(work).owner_session).toBe("s2");
  });

  it("should refuse a corrupt file changed within the last lifetime", () => {
    const work = workDirectory();

    corrupt(work, 60);

    expect(new SessionLeases("s2", "pm", () => NOW).takeover(work, "demo")).toEqual({ status: "corrupt", recent: true });
    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe("{ not json");
  });

  it("should refuse a corrupt lease.json that is a symlink", () => {
    const work = workDirectory();

    writeFileSync(join(work, "elsewhere"), "{ not json");
    symlinkSync(join(work, "elsewhere"), join(work, "lease.json"));

    expect(new SessionLeases("s2", "pm", () => NOW).takeover(work, "demo").status).toBe("unsafe");
  });

  it("should treat a corrupt file the same for the command line", () => {
    const work = workDirectory();

    corrupt(work, 60);
    utimesSync(join(work, "lease.json"), Date.now() / 1000 - 60, Date.now() / 1000 - 60);

    expect(cli(work, "takeover", "--capability", "pm", "--session", "s2").code).toBe(5);
  });
});

describe("class:SessionLeases restart reclaim", () => {
  /**
   * a live lease of session s1 that its holder's restart has orphaned
   * @param changes fields to set on the file
   * @returns the work directory
   */
  const orphaned = (changes: Record<string, unknown> = {}): string => {
    const work = workDirectory();

    new SessionLeases("s1", "pm", () => new Date((EPOCH - GUARD_SECONDS - 30) * 1000)).ensure(work, "demo");
    edit(work, { pid: deadPid(), host: hostname(), ...changes });

    return work;
  };

  it("should reclaim a live lease of the same session and host whose process is gone and heartbeat is stale", () => {
    const work = orphaned();

    expect(new SessionLeases("s1", "pm", () => NOW).takeover(work, "demo")).toMatchObject({ status: "held", kind: "restart", previous: { owner_session: "s1" } });
  });

  it.each([
    ["another session", { owner_session: "s9" }],
    ["another host", { host: "elsewhere.invalid" }],
    ["a process that is still running", { pid: process.pid }],
    ["a heartbeat inside the last minute", { heartbeat_epoch: EPOCH - 5 }],
  ])("should refuse an early reclaim of a lease held by %s", (_, changes) => {
    const work = orphaned(changes);
    const before = readFileSync(join(work, "lease.json"), "utf8");

    expect(new SessionLeases("s1", "pm", () => NOW).takeover(work, "demo").status).toMatch(/foreign|orphaned/);
    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);
  });

  it("should never write the token to disk", () => {
    const work = orphaned();
    const leases = new SessionLeases("s1", "pm", () => NOW);

    leases.takeover(work, "demo");

    const token = leases.reveal("demo") as string;

    for (const name of readdirSync(work)) expect(readFileSync(join(work, name), "utf8")).not.toContain(token);
  });
});
