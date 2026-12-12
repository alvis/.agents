import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { isFilesystemMetadata } from "../../../../scripts/state-codec.ts";
import { APPLE_DOUBLE } from "../../../../scripts/state-codec/test-support.ts";
import { stateWriter } from "../../../../scripts/state-transaction.ts";
import { LEASE_LEDGER, stateLeases } from "./apply.ts";
import { planMigration } from "./plan.ts";
import { verifyMigration } from "./verify.ts";
import { applyLegacy as apply, Crash, fakeDependencies, fakeRegistry, lease, leaseHeartbeat, legacyFixture, plannedLegacy as planned, PLANNED_AT, scratch, snapshot, withoutLeases, withoutLiveState } from "./test-support.ts";

import type { FaultPoint } from "./apply.ts";
import type { Heartbeat } from "./writer.ts";

// every guarded mutation spawns a replace-file shell and every stream write spawns state-write, so one run takes seconds
vi.setConfig({ testTimeout: 60_000 });

describe("fn:applyMigration", () => {
  it("should commit every scope, retire the legacy files, and append one sweep event per stream", () => {
    const fixture = planned("run");

    const result = apply(fixture);
    const journal = readFileSync(join(fixture.root, "works/alpha/state/journal.mdcx"), "utf8");
    const root = readFileSync(join(fixture.root, "works/alpha/state.mdcx"), "utf8");
    const evidence = `ev-sweep-${fixture.digest.slice(0, 12)}`;
    const tree = snapshot(fixture.root, withoutLiveState);

    expect(result).toMatchObject({ status: "applied" });
    expect(Object.keys(tree).filter((path) => /\.md$/.test(path) && !path.includes("/artifacts/") && !isFilesystemMetadata(path))).toEqual([]);
    expect(tree).toHaveProperty(["works/beta/._goal.md"]);
    expect(tree).toHaveProperty(["works/._beta"]);
    expect(Object.keys(tree).filter((path) => path.includes("/artifacts/") && isFilesystemMetadata(path))).toEqual([]);
    expect(tree).toHaveProperty(["overview.mdcx"]);
    expect(journal.match(/eventType: sweep/g)).toHaveLength(1);
    expect(journal).toContain(`../state.mdcx#${evidence}`);
    expect(root).toContain(`#${evidence}`);
    expect(root).toContain(fixture.digest);
  });

  it("should mark the global scope in legacy/MIGRATION.json while migrating it and seal the marker on commit", () => {
    const fixture = planned("run");
    const marker = (): unknown => JSON.parse(readFileSync(join(fixture.root, "legacy/MIGRATION.json"), "utf8"));

    expect(() =>
      apply(fixture, {
        fault: (point) => {
          if (point.step === "seal" && point.scope === "") throw new Crash("seal");
        },
      }),
    ).toThrow(Crash);
    expect(marker()).toEqual(expect.objectContaining({ status: "migrating", planDigest: fixture.digest }));

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    expect(marker()).toEqual(expect.objectContaining({ status: "committed", planDigest: fixture.digest }));
  });

  it("should verify a migrated root beside AppleDouble sidecars of legacy names, files, and folders", () => {
    const fixture = planned("run");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    mkdirSync(join(fixture.root, "works/alpha/legacy"), { recursive: true });
    for (const path of ["._overview.md", "works/alpha/._state.md", "works/alpha/._legacy", "works/alpha/legacy/._state.mdcx"])
      writeFileSync(join(fixture.root, path), APPLE_DOUBLE);

    expect(verifyMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, dependencies: fakeDependencies })).toMatchObject({ status: "verified" });
  });

  it("should report a legacy state document left at the state root after the global scope sealed", () => {
    const fixture = planned("run");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    writeFileSync(join(fixture.root, "overview.md"), "# Overview\n");

    const verified = verifyMigration({ stateRoot: fixture.root, backupDir: fixture.backupDir, dependencies: fakeDependencies });

    expect(verified).toMatchObject({ status: "issues" });
    expect(verified.status === "issues" && verified.scopes.find(({ scope }) => scope === "")).toMatchObject({ progress: "sealed", legacy: ["overview.md"] });
  });

  it("should refuse a wrong digest without mutating anything", () => {
    const fixture = planned("approval");

    const result = apply(fixture, { approve: "0".repeat(64) });

    expect(result).toMatchObject({ status: "approval_mismatch" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse when the state changed after the plan", () => {
    const fixture = planned("changed");

    writeFileSync(join(fixture.root, "works/beta/goal.md"), "{}");
    const before = snapshot(fixture.root, withoutLeases);

    const result = apply(fixture);

    expect(result).toMatchObject({ status: "state_changed" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(before);
  });

  it("should refuse a backup directory inside the state root or the states folder", () => {
    const fixture = planned("location");

    const inRoot = apply(fixture, { backupDir: join(fixture.root, "backup") });
    const inStates = apply(fixture, { statesParent: join(fixture.root, "..") });

    expect(inRoot).toMatchObject({ status: "invalid" });
    expect(inStates).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should refuse a backup tampered with before verification without mutating the state", () => {
    const fixture = planned("tamper-apply");
    const tamper = (point: FaultPoint): void => {
      if (point.step === "verify") writeFileSync(join(fixture.backupDir, "files/works/alpha/goal.md"), "tampered");
    };

    const result = apply(fixture, { fault: tamper });

    expect(result).toMatchObject({ status: "invalid" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });

  it("should skip a stream under a foreign live lease and block the global scope", () => {
    const fixture = planned("foreign");

    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");
    const result = apply(fixture);

    expect(result).toMatchObject({
      status: "partial",
      scopes: [
        { scope: "works/alpha", status: "committed" },
        { scope: "works/beta", status: "skipped", detail: ["contended"] },
        { scope: "", status: "blocked", detail: ["works/beta"] },
      ],
    });
  });

  it("should report a sealed stream committed on a rerun, whoever holds its lease now", () => {
    const fixture = planned("sealed-foreign");

    expect(apply(fixture)).toMatchObject({ status: "applied" });
    lease("acquire", "--work-dir", join(fixture.root, "works/beta"), "--session", "someone-else", "--capability", "pm");

    expect(apply(fixture)).toMatchObject({ status: "applied", scopes: expect.arrayContaining([{ scope: "works/beta", status: "committed" }]) });
  });

  it("should renew the stream leases a crashed run recorded instead of contending with them", () => {
    const fixture = planned("ledger");
    const ledger = join(fixture.backupDir, LEASE_LEDGER);
    // a run killed after acquiring beta's lease never releases it
    const crashed = stateLeases(fixture.root, new Map(), true, ledger).lease("works/beta");

    const result = apply(fixture, { leases: stateLeases(fixture.root, new Map([["alpha", fixture.token]]), true, ledger) });

    expect(crashed).toMatchObject({ status: "held", acquired: true });
    expect(result).toMatchObject({ status: "applied" });
    expect(JSON.parse(readFileSync(ledger, "utf8"))).toEqual({});
  });

  it("should leave no folder a stream writer made before a later write failed", () => {
    // an unowned note becomes a history document in a `legacy/` folder the stream has not got yet
    const fixture = planned("writer-folders", (root) => writeFileSync(join(root, "works/beta/notes.md"), "# Notes\n\nShelf order.\n"));
    const folders = (root: string): string[] =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
        .filter((folder) => folder.startsWith("works/beta") && !folder.includes("checkpoints"))
        .sort();
    const before = folders(fixture.root);
    let made = false;
    // state-write makes a target's folder; the transaction's own rollback removes the file but not the folder
    const streamWriter: typeof stateWriter = (workDirectory, token, options) => {
      const base = stateWriter(workDirectory, token, options);

      if (!workDirectory.endsWith("works/beta")) return base;

      return (operation) => {
        // the transaction's own rollback removals and restores still go through
        if (made && !("remove" in operation) && !("restore" in operation)) return { status: "failed", detail: `injected failure at ${operation.path}` };

        const result = base(operation);

        made = operation.path.includes("/legacy/");

        return result;
      };
    };

    const result = apply(fixture, { streamWriter });

    expect(made).toBe(true);
    expect(result).toMatchObject({ status: "rolled_back", scopes: expect.arrayContaining([{ scope: "works/beta", status: "rolled_back", detail: expect.any(Array) }]) });
    expect(folders(fixture.root)).toEqual(before);
  });

  it("should stop on a lost owner lease and write nothing after it", () => {
    const fixture = planned("lease-lost");
    const real = leaseHeartbeat(fixture.ownerDirectory, fixture.token);
    let calls = 0;
    let atLoss: Record<string, string> = {};
    // the fifth heartbeat falls inside the first stream's retain step
    const heartbeat: Heartbeat = () => {
      calls += 1;

      if (calls < 5) return real();

      atLoss = snapshot(fixture.root, withoutLeases);

      return { status: "lease_lost", detail: "expired" };
    };

    const result = apply(fixture, { heartbeat });

    expect(result).toMatchObject({ status: "lease_lost" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(atLoss);
  });
});

describe("fn:planMigration", () => {
  it.each([
    ["a root whose only legacy state document no kind migrates", "", "overview.md", (root: string) => writeFileSync(join(root, "overview.md"), "# Overview\n")],
    ["a stream holding a legacy state document no kind migrates", "works/alpha", "works/alpha/plan.md", (root: string) => writeFileSync(join(root, "works/alpha/plan.md"), "# Plan\n")],
  ])("should block and name %s instead of planning nothing to migrate", (_, scope, path, edit) => {
    const root = scope ? legacyFixture(scratch("unsupported-state")).root : join(scratch("unsupported-state-only"), "state");

    mkdirSync(root, { recursive: true });
    edit(root);
    const plan = planMigration({
      stateRoot: root,
      backupDir: join(root, "..", "backup"),
      plannedAt: PLANNED_AT,
      dependencies: { ...fakeDependencies, registry: { stream: fakeRegistry.stream, charter: fakeRegistry.charter, journal: fakeRegistry.journal } },
    });

    expect(plan.scopes.find((entry) => entry.scope === scope)?.verdict).toEqual({ status: "blocked", reason: "unsupported_state", issues: [expect.stringContaining(path)] });
  });
});
