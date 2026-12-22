import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { LeaseWriter } from "./lease-write.ts";
import { HEARTBEAT_SECONDS, SessionLeases } from "./stream-lease.ts";

// runs while a new file is staged beside its target, between the writer's check of the old bytes and its replace
const staging = vi.hoisted(() => ({ hook: undefined as (() => void) | undefined }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();

  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>): void => {
      fs.writeFileSync(...args);

      const { hook } = staging;

      if (hook !== undefined && /\/\.notes\.txt\.[0-9a-f]{12}$/.test(String(args[0]))) {
        staging.hook = undefined;
        hook();
      }
    },
  };
});

const roots: string[] = [];

afterEach(() => {
  staging.hook = undefined;

  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * a stream under a lease this test holds
 * @returns its work directory, the lease token, and a reader of the lease's heartbeat
 */
function stream(): { readonly work: string; readonly token: string; readonly heartbeat: (epoch?: number) => number } {
  const root = mkdtempSync(join(tmpdir(), "lease-write-"));
  const work = join(root, "works/demo");
  const lease = join(work, "lease.json");
  const leases = new SessionLeases("s1", "main");

  roots.push(root);
  mkdirSync(work, { recursive: true });
  leases.ensure(work, "demo");

  return {
    work,
    token: leases.reveal("demo") as string,
    heartbeat: (epoch) => {
      const record = JSON.parse(readFileSync(lease, "utf8")) as { heartbeat_epoch: number; expires_at_epoch: number; ttl_seconds: number };

      if (epoch !== undefined) writeFileSync(lease, JSON.stringify({ ...record, heartbeat_epoch: epoch, expires_at_epoch: epoch + record.ttl_seconds }));

      return epoch ?? record.heartbeat_epoch;
    },
  };
}

/** a plain file under the work directory, which no document kind binds */
const NOTES = { scope: "work", path: "notes.txt" } as const;

/**
 * names bytes as `expected` does
 * @param text the content
 * @returns its SHA-256 hex
 */
function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("cl:LeaseWriter", () => {
  it("should report what a write replaced and whether it changed anything", () => {
    const { work, token } = stream();
    const writer = new LeaseWriter({ workDirectory: work, token });

    expect(writer.write(NOTES, "one")).toMatchObject({ status: "written", bytes: 3, previous: undefined, changed: true });
    expect(writer.write(NOTES, "two")).toMatchObject({ status: "written", previous: Buffer.from("one"), changed: true });
    expect(readFileSync(join(work, "notes.txt"), "utf8")).toBe("two");
    expect(statSync(join(work, "notes.txt")).mode & 0o777).toBe(0o600);
  });

  it("should leave a file that already holds the content untouched", () => {
    const { work, token } = stream();
    const file = join(work, "notes.txt");

    writeFileSync(file, "same");
    utimesSync(file, 1_000, 1_000);

    expect(new LeaseWriter({ workDirectory: work, token }).write(NOTES, "same")).toMatchObject({ status: "written", changed: false });
    expect(statSync(file).mtimeMs).toBe(1_000_000);
  });

  it("should renew the lease for the first of several writes once its heartbeat has aged, and not again", () => {
    const { work, token, heartbeat } = stream();
    const writer = new LeaseWriter({ workDirectory: work, token });
    const now = Math.floor(Date.now() / 1000);

    heartbeat(now - HEARTBEAT_SECONDS);
    writer.write(NOTES, "one");
    expect(heartbeat()).toBeGreaterThanOrEqual(now);

    // a heartbeat no clock reading of this test can produce shows whether a later write rewrote it
    const fresh = heartbeat(now - 5);

    writer.write(NOTES, "two");
    expect(heartbeat()).toBe(fresh);
  });

  it("should refuse every write once another holder has the lease, whatever it wrote before", () => {
    const { work, token } = stream();
    const writer = new LeaseWriter({ workDirectory: work, token });

    writer.write(NOTES, "one");
    rmSync(join(work, "lease.json"));
    new SessionLeases("s2", "main").ensure(work, "demo");

    expect(writer.write(NOTES, "two")).toMatchObject({ status: "lease_foreign", lease_path: expect.stringContaining("lease.json"), lease: { owner_session: "s2" } });
    expect(writer.remove({ scope: "work", path: "goal.mdcx" })).toMatchObject({ status: "lease_foreign" });
    expect(readFileSync(join(work, "notes.txt"), "utf8")).toBe("one");
  });

  it("should keep the bytes another writer left between its check and its replace", () => {
    const { work, token } = stream();
    const file = join(work, "notes.txt");

    writeFileSync(file, "read");
    staging.hook = () => writeFileSync(file, "theirs");

    expect(new LeaseWriter({ workDirectory: work, token }).write(NOTES, "ours", { expected: digest("read") })).toEqual({ status: "stale", target: "notes.txt", expected: digest("read"), actual: digest("theirs") });
    expect(readFileSync(file, "utf8")).toBe("theirs");
    expect(readdirSync(work).sort()).toEqual(["lease.json", "notes.txt"]);
  });

  it("should create the folders of a new file only once the write may land", () => {
    const { work, token } = stream();
    const target = { scope: "work", path: "artifacts/evidence/run.log" } as const;

    expect(new LeaseWriter({ workDirectory: work, token: "wrong" }).write(target, "log")).toMatchObject({ status: "lease_foreign" });
    expect(existsSync(join(work, "artifacts"))).toBe(false);
    expect(new LeaseWriter({ workDirectory: work, token }).write(target, "log")).toMatchObject({ status: "written" });
    expect(readFileSync(join(work, target.path), "utf8")).toBe("log");
  });
});
