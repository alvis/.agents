import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { claimGuard, GUARD_SECONDS, HEARTBEAT_SECONDS, SessionLeases, TTL_SECONDS } from "./stream-lease.ts";

import type { LeaseRecord } from "./stream-lease.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();

  return { ...fs, writeFileSync: vi.fn(fs.writeFileSync) } satisfies Partial<typeof import("node:fs")>;
});

const script = resolve(import.meta.dirname, "..", "state-lease");
const NOW = new Date("2026-12-14T10:00:00Z");
const EPOCH = NOW.getTime() / 1000;

/**
 * a work directory in a scratch root
 * @returns its absolute path, named `demo`
 */
function workDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "stream-lease-"));

  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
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
function cli(work: string, verb: string, ...args: string[]): { readonly code: number; readonly reply: { readonly status: string; readonly token?: string } } {
  const done = spawnSync("/bin/bash", [script, verb, "--work-dir", work, ...args], { encoding: "utf8", env: { ...process.env, ESSENTIAL_LEASE_TOKEN: "" } });

  return { code: done.status ?? 1, reply: JSON.parse(done.stdout) as { status: string; token?: string } };
}

/**
 * reads the lease file
 * @param work the work directory
 * @returns the parsed record
 */
function record(work: string): LeaseRecord {
  return JSON.parse(readFileSync(join(work, "lease.json"), "utf8")) as LeaseRecord;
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

describe("cl:SessionLeases one implementation", () => {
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

    tool.adopt("demo", made.reply.token as string);

    expect(tool.renew(work, "demo").status).toBe("held");
    expect(record(work)).toMatchObject({ state_revision: 4, owner_session: "s1" });
    expect(cli(work, "heartbeat", "--token", made.reply.token as string).reply.status).toBe("renewed");

    const other = workDirectory();
    const fresh = new SessionLeases("s2", "pm");

    fresh.ensure(other, "demo");

    const token = fresh.reveal("demo") as string;

    expect(cli(other, "status", "--token", token).reply.status).toBe("held");
    expect(cli(other, "release", "--token", token).reply.status).toBe("released");
    expect(readdirSync(other)).toEqual([]);
  });

  it.each([
    ["leaves a fresh heartbeat alone", TTL_SECONDS, TTL_SECONDS, HEARTBEAT_SECONDS - 1, false],
    ["renews one that has aged", TTL_SECONDS, TTL_SECONDS, HEARTBEAT_SECONDS, true],
    ["renews a short lease at half its lifetime", 20, 20, 10, true],
    ["renews one granting another lifetime than the writer's", TTL_SECONDS, 60, 1, true],
    ["renews one a clock set back left in the future", TTL_SECONDS, TTL_SECONDS, -5, true],
  ])("should keep a held lease so that it %s", (_, granted, ttl, age, renews) => {
    const work = workDirectory();
    const owner = new SessionLeases("s1", "main", () => NOW, granted);

    owner.ensure(work, "demo");

    const at = EPOCH + age;
    const writer = new SessionLeases("", "", () => new Date(at * 1000), ttl);

    writer.adopt("demo", owner.reveal("demo") as string);

    const kept = writer.keep(work, "demo", record(work));

    expect(kept).toMatchObject({ status: "held", acquired: false, record: { heartbeat_epoch: renews ? at : EPOCH } });
    expect(record(work)).toMatchObject({ heartbeat_epoch: renews ? at : EPOCH, expires_at_epoch: renews ? at + ttl : EPOCH + granted });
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

describe("cl:SessionLeases corrupt lease.json", () => {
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

describe("cl:SessionLeases restart reclaim", () => {
  /**
   * a live lease of session s1 that its holder's restart has orphaned
   * @param changes fields to set on the file
   * @returns the work directory
   */
  const orphaned = (changes: Record<string, unknown> = {}): string => {
    const work = workDirectory();

    new SessionLeases("s1", "pm", () => new Date((EPOCH - GUARD_SECONDS - 30) * 1000), TTL_SECONDS, true).ensure(work, "demo");
    edit(work, { server_pid: deadPid(), host: hostname(), ...changes });

    return work;
  };

  it.each([
    ["live", {}],
    ["expired", { expires_at_epoch: EPOCH - 1 }],
  ])("should give back a %s lease of the same session and host whose process is gone and heartbeat is stale, unasked", (_, changes) => {
    const work = orphaned(changes);

    expect(new SessionLeases("s1", "pm", () => NOW, TTL_SECONDS, true).ensure(work, "demo")).toMatchObject({ status: "held", kind: "restart", previous: { owner_session: "s1" } });
  });

  it.each([
    ["another session", { owner_session: "s9" }],
    ["another host", { host: "elsewhere.invalid" }],
    ["a process that is still running", { server_pid: process.pid }],
    ["a lease that records no server process", { server_pid: undefined }],
    ["a heartbeat inside the last minute", { heartbeat_epoch: EPOCH - 5 }],
  ])("should refuse an early reclaim of a lease held by %s", (_, changes) => {
    const work = orphaned(changes);
    const before = readFileSync(join(work, "lease.json"), "utf8");

    for (const verb of ["ensure", "takeover"] as const) expect(new SessionLeases("s1", "pm", () => NOW, TTL_SECONDS, true)[verb](work, "demo").status).toMatch(/foreign|orphaned/);

    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);
  });

  it("should never reclaim from the command line, whatever session it names", () => {
    const work = workDirectory();

    new SessionLeases("s1", "pm", () => new Date(Date.now() - 90_000), TTL_SECONDS, true).ensure(work, "demo");
    edit(work, { server_pid: deadPid(), host: hostname() });

    const before = readFileSync(join(work, "lease.json"), "utf8");

    for (const verb of ["ensure", "takeover"]) {
      const attack = cli(work, verb, "--capability", "evil", "--session", "s1");

      expect(attack.code).not.toBe(0);
      expect(attack.reply.token).toBeUndefined();
    }

    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);
  });

  it("should keep the holder's pid, host, and session through a heartbeat from a child process, so no other process can reclaim", () => {
    const work = workDirectory();
    const server = new SessionLeases("s1", "pm", () => new Date(Date.now() - 200_000), TTL_SECONDS, true);

    server.ensure(work, "demo");

    const held = record(work);
    const beat = cli(work, "heartbeat", "--token", server.reveal("demo") as string, "--session", "s1");

    expect(beat.code).toBe(0);
    expect(record(work)).toMatchObject({ pid: held.pid, server_pid: held.server_pid, host: held.host, owner_session: "s1" });
    expect(record(work).heartbeat_epoch).toBeGreaterThan(held.heartbeat_epoch);

    // the server is gone and the heartbeat is old: only a restarted tool may take it, never the shell
    edit(work, { server_pid: deadPid(), heartbeat_epoch: Math.floor(Date.now() / 1000) - 120 });

    const before = readFileSync(join(work, "lease.json"), "utf8");

    expect(cli(work, "takeover", "--capability", "evil", "--session", "s1").code).toBe(5);
    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);
  });

  it("should refuse a takeover from the same session 120 seconds after a command-line acquire", () => {
    const work = workDirectory();

    expect(cli(work, "acquire", "--capability", "pm", "--session", "s1").code).toBe(0);

    const before = readFileSync(join(work, "lease.json"), "utf8");

    expect(record(work).server_pid).toBeUndefined();
    expect(new SessionLeases("s1", "pm", () => new Date(Date.now() + 120_000), TTL_SECONDS, true).takeover(work, "demo").status).toBe("orphaned");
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

describe("cl:SessionLeases guard discipline", () => {
  it("should report busy from the tool after one try at the guard, and leave the lease untouched", () => {
    const work = workDirectory();
    const leases = new SessionLeases("s1", "pm", undefined, TTL_SECONDS, true);

    leases.ensure(work, "demo");

    const before = readFileSync(join(work, "lease.json"), "utf8");
    const guard = claimGuard(join(work, ".lease.takeover"));
    const written = vi.mocked(writeFileSync).mock.calls.length;

    expect(leases.renew(work, "demo").status).toBe("busy");
    expect(leases.release(work, "demo").status).toBe("busy");
    expect(vi.mocked(writeFileSync).mock.calls.slice(written).map(([path]) => path)).toEqual(Array(2).fill(join(work, ".lease.takeover")));
    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);

    guard?.release();

    expect(leases.release(work, "demo")).toEqual({ status: "released", held: true });
  });

  it("should refuse a release by an expired owner once a takeover installed another lease, and keep the new one", () => {
    const work = workDirectory();
    const first = new SessionLeases("s1", "pm", () => new Date(NOW.getTime() - 2000_000));
    const second = new SessionLeases("s2", "pm", () => NOW);

    first.ensure(work, "demo");

    expect(second.takeover(work, "demo")).toMatchObject({ status: "held", kind: "expired" });
    expect(first.release(work, "demo").status).toBe("foreign");
    expect(record(work).owner_session).toBe("s2");
    expect(second.release(work, "demo")).toEqual({ status: "released", held: true });
  });

  it("should recheck the age of a corrupt file under the guard", () => {
    const work = workDirectory();
    const lease = join(work, "lease.json");

    writeFileSync(lease, "{ not json");
    utimesSync(lease, EPOCH - TTL_SECONDS - 10, EPOCH - TTL_SECONDS - 10);

    // a live holder touches the file once the takeover guard is held
    const clock = (): Date => {
      if (existsSync(join(work, ".lease.takeover"))) utimesSync(lease, EPOCH - 10, EPOCH - 10);

      return NOW;
    };

    expect(new SessionLeases("s2", "pm", clock).takeover(work, "demo")).toEqual({ status: "corrupt", recent: true });
    expect(readFileSync(lease, "utf8")).toBe("{ not json");
  });

  it("should exit 3 and say contended when the command line meets a busy guard, never report renewed or released", () => {
    const work = workDirectory();
    const acquired = cli(work, "acquire", "--capability", "pm", "--session", "s1");
    const token = acquired.reply.token as string;
    const before = readFileSync(join(work, "lease.json"), "utf8");
    const guard = claimGuard(join(work, ".lease.takeover"));

    for (const verb of ["heartbeat", "release"]) {
      const outcome = cli(work, verb, "--token", token, "--session", "s1");

      expect(outcome.code).toBe(3);
      expect(outcome.reply.status).toBe("contended");
    }

    expect(readFileSync(join(work, "lease.json"), "utf8")).toBe(before);

    guard?.release();

    expect(cli(work, "heartbeat", "--token", token, "--session", "s1").code).toBe(0);
  });

  it("should exit 5 for a heartbeat or release of a lease it does not hold, and 4 for a heartbeat on one that lapsed", () => {
    const work = workDirectory();
    const token = cli(work, "acquire", "--capability", "pm", "--session", "s1").reply.token as string;

    expect(cli(work, "heartbeat", "--token", "wrong", "--session", "s1").code).toBe(5);
    expect(cli(work, "release", "--token", "wrong", "--session", "s1").code).toBe(5);

    edit(work, { expires_at_epoch: 1 });

    expect(cli(work, "heartbeat", "--token", token, "--session", "s1").code).toBe(4);
  });
});
