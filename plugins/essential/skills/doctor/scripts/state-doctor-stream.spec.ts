import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SIZE_LIMIT } from "./state-doctor.ts";
import {
  checks,
  daysAgo,
  runDoctor,
  StateRoot,
  stream,
} from "./test-support.ts";

const ID = "atlas-billing";

/**
 * diagnoses one stream as JSON
 * @param workDir absolute stream directory
 * @returns the doctor run
 */
function diagnose(workDir: string) {
  return runDoctor("--work-dir", workDir, "--json", "--strict");
}

describe("state-doctor lifecycle rules", () => {
  it("passes a recently completed stream with merged evidence", () => {
    const run = diagnose(stream(new StateRoot(), ID));

    expect(run.findings).toEqual([]);
    expect(run.status).toBe(0);
  });

  it("dates a migrated completion that only quotes its legacy file by the journal", () => {
    const run = diagnose(
      stream(new StateRoot(), ID, {
        statusAt: [daysAgo(10)],
        completion: {
          state: "legacy",
          quote: "Shipped in PR 219",
          origin: { source: { uri: "state.md", hash: "a".repeat(64) }, migratedAt: daysAgo(10), line: 3 },
        },
      }),
    );

    expect(checks(run.findings)).toEqual(["warning retention"]);
  });

  it.each([
    ["migrating", ["error interrupted-migration"]],
    ["committed", []],
  ])("reports a migration marker whose status is %s accordingly", (status, expected) => {
    const workDir = stream(new StateRoot(), ID);
    const marker = { schema: "essential.state-migration-marker/v1", backupDir: "/backups/run", planDigest: "b".repeat(64), status };

    mkdirSync(join(workDir, "artifacts/legacy-state"), { recursive: true });
    writeFileSync(join(workDir, "artifacts/legacy-state/MIGRATION.json"), JSON.stringify(marker));

    const run = diagnose(workDir);

    expect(checks(run.findings)).toEqual(expected);
    if (expected.length) expect(run.findings[0]).toMatchObject({ fix: expect.stringContaining("/backups/run") });
  });

  it("reports a migration marker that does not parse as an interrupted migration of unknown status", () => {
    const workDir = stream(new StateRoot(), ID);

    mkdirSync(join(workDir, "artifacts/legacy-state"), { recursive: true });
    writeFileSync(join(workDir, "artifacts/legacy-state/MIGRATION.json"), '{"backupDir": "/backups/ru');

    const run = diagnose(workDir);

    expect(run.findings).toEqual([
      expect.objectContaining({
        severity: "error",
        work: ID,
        check: "interrupted-migration",
        path: `works/${ID}/artifacts/legacy-state/MIGRATION.json`,
      }),
    ]);
  });

  it.each([
    ["migrating", ["error interrupted-migration"]],
    ["committed", []],
  ])("reports the global scope's migration marker whose status is %s from a stream check", (status, expected) => {
    const state = new StateRoot();
    const workDir = stream(state, ID);

    state.file("legacy/MIGRATION.json", JSON.stringify({ backupDir: "/backups/run", planDigest: "b".repeat(64), status }));

    const run = diagnose(workDir);

    expect(checks(run.findings)).toEqual(expected);
    if (expected.length)
      expect(run.findings[0]).toMatchObject({ work: "state-root", path: "legacy/MIGRATION.json", fix: expect.stringContaining("/backups/run") });
  });

  it.each([
    ["migrating", ["error interrupted-migration"]],
    ["committed", []],
  ])("reports the global scope's migration marker whose status is %s from a state-root check, never as unrecognized", (status, expected) => {
    const state = new StateRoot();
    const at = daysAgo(1);

    stream(state, ID, { statusAt: [at] });
    state.overview({ [ID]: { phase: "completed", nextAction: "Publish the contract pull request.", lastProgress: at.slice(0, 10) } });
    state.file("legacy/MIGRATION.json", JSON.stringify({ backupDir: "/backups/run", planDigest: "b".repeat(64), status }));

    expect(checks(runDoctor("--state-dir", state.root, "--json").findings)).toEqual(expected);
  });

  it("asks to archive a completed stream past the retention window", () => {
    const run = diagnose(stream(new StateRoot(), ID, { statusAt: [daysAgo(10)] }));

    expect(checks(run.findings)).toEqual(["warning retention"]);
    expect(run.status).toBe(0);
  });

  it("holds a completed stream with a named blocker instead of archiving it", () => {
    const run = diagnose(
      stream(new StateRoot(), ID, {
        statusAt: [daysAgo(10)],
        root: { blockedOn: "Legal sign-off on the licence" },
      }),
    );

    expect(checks(run.findings)).toEqual(["info retention"]);
  });

  it("flags an unknown blocker once it outlives a working week", () => {
    const fresh = diagnose(
      stream(new StateRoot(), ID, {
        root: { phase: "working" },
        keep: ["task"],
        statusAt: [daysAgo(2)],
      }),
    );
    const stale = diagnose(
      stream(new StateRoot(), ID, {
        root: { phase: "working", blockedOn: "unknown" },
        keep: ["task"],
        statusAt: [daysAgo(9)],
      }),
    );

    expect(fresh.findings).toEqual([]);
    expect(checks(stale.findings)).toEqual(["warning blocked-on"]);
  });

  it.each(["nobody", "idle 3d", "waiting: review"])(
    "rejects blockedOn %s as naming no answerable question",
    (blockedOn) => {
      const run = diagnose(
        stream(new StateRoot(), ID, {
          root: { phase: "working", blockedOn },
          keep: ["task"],
          statusAt: [daysAgo(1)],
        }),
      );

      expect(checks(run.findings)).toEqual(["warning blocked-on"]);
    },
  );

  it("refuses completion without a merged pull request", () => {
    const state = new StateRoot();
    const run = diagnose(
      stream(state, ID, {
        submission: {
          delivery: "coding",
          pullRequests: [
            {
              number: 1,
              url: "https://github.com/example/repository/pull/1",
              repository: "example/repository",
              head: "feat/x",
              status: "open",
            },
          ],
        },
      }),
    );
    const unsubmitted = diagnose(
      stream(new StateRoot(), ID, { keep: ["task", "completion"] }),
    );

    expect(checks(run.findings)).toEqual(["error merge-evidence"]);
    expect(run.status).toBe(1);
    expect(checks(unsubmitted.findings)).toEqual(["error merge-evidence"]);
  });

  it("requires a charter once a stream leaves planned", () => {
    const run = diagnose(
      stream(new StateRoot(), ID, {
        root: { phase: "working" },
        keep: ["task"],
        charter: false,
      }),
    );

    expect(checks(run.findings)).toEqual(["error charter"]);
  });

  it("refuses work on a pending specification", () => {
    const run = diagnose(
      stream(new StateRoot(), ID, {
        root: { phase: "working" },
        keep: ["task"],
        charter: {
          specification: { sourceKind: "pending", verificationStatus: "pending" },
        },
      }),
    );

    expect(checks(run.findings)).toEqual(["error specification-provenance"]);
  });

  it("verifies a materialized specification by its receipt hash", () => {
    const receipt = "artifacts/spec-sync/materializations/rev-12.json";
    const bytes = '{"base":"rev-12"}\n';
    const specification = (hash: string) => ({
      specification: {
        sourceKind: "external",
        canonical: "https://example.com/specs/state",
        acceptedBase: "rev-12",
        verificationStatus: "verified",
        verifiedAt: daysAgo(3),
        materialization: { copy: "spec/", receipt: { uri: receipt, hash, base: "rev-12" } },
      },
    });
    const digest = createHash("sha256").update(bytes).digest("hex");
    const intact = stream(new StateRoot(), ID, { charter: specification(digest) });
    const tampered = stream(new StateRoot(), ID, { charter: specification(digest) });

    for (const workDir of [intact, tampered]) {
      mkdirSync(join(workDir, "spec"));
      mkdirSync(join(workDir, "artifacts/spec-sync/materializations"), {
        recursive: true,
      });
    }
    writeFileSync(join(intact, receipt), bytes);
    writeFileSync(join(tampered, receipt), "edited\n");

    expect(diagnose(intact).findings).toEqual([]);
    expect(checks(diagnose(tampered).findings)).toEqual([
      "error specification-provenance",
    ]);
  });

  it("never reads a receipt reached through a linked directory outside the stream", () => {
    // the schema pins the receipt under artifacts/spec-sync/materializations/, so a link is the only way out
    const state = new StateRoot();
    const uri = "artifacts/spec-sync/materializations/rev-12.json";
    const bytes = '{"base":"rev-12"}\n';
    const digest = createHash("sha256").update(bytes).digest("hex");

    state.file(`outside/${uri.replace("artifacts/", "")}`, bytes);

    const workDir = stream(state, ID, {
      charter: {
        specification: {
          sourceKind: "external",
          canonical: "https://example.com/specs/state",
          acceptedBase: "rev-12",
          verificationStatus: "verified",
          verifiedAt: daysAgo(3),
          materialization: {
            copy: "spec/",
            // the recorded hash matches the outside file, so only containment can refuse it
            receipt: { uri, hash: digest, base: "rev-12" },
          },
        },
      },
    });

    mkdirSync(join(workDir, "spec"));
    symlinkSync(join(state.root, "outside"), join(workDir, "artifacts"));

    const { findings } = diagnose(workDir);

    expect(findings.filter(({ severity }) => severity === "error")).toEqual([
      expect.objectContaining({ check: "specification-provenance" }),
    ]);
    // a hash in a message would prove the outside file was read
    expect(findings.some(({ message }) => message.includes(digest))).toBe(false);
  });

  it("reports a reached child mirror where the root registry belongs", () => {
    const state = new StateRoot();
    const workDir = stream(state, ID, {
      root: {
        role: "child",
        parentTask: "task-LFE",
        phase: undefined,
        planRevision: undefined,
        writtenUnder: undefined,
        syncState: undefined,
        reviewState: undefined,
        currentTask: undefined,
        nextOwner: undefined,
        nextAction: undefined,
        continuationIntent: undefined,
      },
      keep: [],
    });

    expect(diagnose(workDir).findings).toEqual([
      expect.objectContaining({
        check: "graph_violation",
        path: `works/${ID}/state.mdcx`,
        message: expect.stringContaining("child mirror"),
      }),
    ]);
  });

  it("reports a journal that understates completion", () => {
    const run = diagnose(
      stream(new StateRoot(), ID, {
        statusAt: [daysAgo(2)],
        completion: undefined,
      }),
    );
    const state = new StateRoot();
    const workDir = stream(state, ID, { statusAt: [] });

    expect(run.findings).toEqual([]);
    expect(checks(diagnose(workDir).findings)).toEqual(["warning journal-freshness"]);
  });

  it("reports a journal index whose tail disagrees with its newest segment", () => {
    const state = new StateRoot();
    const workDir = stream(state, ID, { statusAt: [] });
    const event = (at: string, sequence: number) => ({
      type: "event",
      ref: `event-${sequence}-1`,
      attributes: {
        at,
        actor: "main-agent",
        capability: "pm",
        eventType: "status",
        subject: ID,
        summary: "Moved",
      },
      body: "",
    });
    const header = { schema: "essential.state/v1", workId: ID };

    state.document(`works/${ID}/state/2-journal.mdcx`, "journal", header, [
      event(daysAgo(1), 2),
    ] as never);
    state.document(
      `works/${ID}/state/journal.mdcx`,
      "journal",
      { ...header, segments: ["2-journal.mdcx"] },
      [event(daysAgo(5), 1)] as never,
    );

    expect(checks(diagnose(workDir).findings)).toEqual(["warning journal-segments"]);
  });

  it("should flag a root registry near the size limit and any stream document over it", () => {
    const near = stream(new StateRoot(), ID);
    const over = stream(new StateRoot(), ID);
    const pad = (workDir: string, bytes: number): void => {
      const path = join(workDir, "state.mdcx");

      appendFileSync(path, `\n${"x".repeat(bytes - statSync(path).size - 2)}\n`);
    };

    pad(near, SIZE_LIMIT - 500);
    pad(over, SIZE_LIMIT + 100);

    expect(checks(diagnose(near).findings)).toEqual(["warning size"]);
    expect(checks(diagnose(over).findings)).toEqual(["error size"]);
  });

  it("checks the lease against the revision it guards", () => {
    const expired = stream(new StateRoot(), ID);
    const ahead = stream(new StateRoot(), ID);
    const broken = stream(new StateRoot(), ID);

    writeFileSync(
      join(expired, "lease.json"),
      JSON.stringify({ expires_at_epoch: 1, state_revision: "7" }),
    );
    writeFileSync(
      join(ahead, "lease.json"),
      JSON.stringify({ expires_at_epoch: 4e9, state_revision: "8" }),
    );
    writeFileSync(join(broken, "lease.json"), "{");

    expect(checks(diagnose(expired).findings)).toEqual(["warning lease"]);
    expect(checks(diagnose(ahead).findings)).toEqual(["error lease"]);
    expect(checks(diagnose(broken).findings)).toEqual(["error lease"]);
  });

  it("asks for an owner on what outlives the stream", () => {
    const run = diagnose(
      stream(new StateRoot(), ID, {
        completion: {
          completedAt: daysAgo(1),
          landing: ["#ev-contract-tests"],
          promotion: { mode: "paths", paths: [{ uri: "docs/a.md", revision: "afc05d67" }] },
          outlives: [
            { summary: "Rotate the key", owner: "nobody", carrier: { uri: "ops/keys.md", revision: "afc05d67" } },
          ],
          decisionDispositions: [],
        },
      }),
    );

    expect(checks(run.findings)).toEqual(["warning outlives"]);
  });

  it("skips live-only rules on an archived stream", () => {
    const state = new StateRoot();
    const live = stream(state, ID, { statusAt: [] });
    const archived = join(state.root, "archive", ID);

    mkdirSync(join(state.root, "archive"));
    renameSync(live, archived);
    writeFileSync(join(archived, "lease.json"), JSON.stringify({ expires_at_epoch: 1 }));
    const fresh = stream(new StateRoot(), ID, { statusAt: [] });
    writeFileSync(join(fresh, "lease.json"), JSON.stringify({ expires_at_epoch: 1 }));

    expect(diagnose(archived).findings).toEqual([]);
    expect(checks(diagnose(fresh).findings)).toEqual([
      "warning journal-freshness",
      "warning lease",
    ]);
  });

  it("reports a non-conforming work ID without asking to rename it", () => {
    const run = diagnose(stream(new StateRoot(), "20261206-fix-a1b2c3"));

    expect(run.findings).toEqual([
      expect.objectContaining({
        severity: "info",
        check: "work-id-naming",
        message: expect.stringContaining("never renamed"),
      }),
    ]);
  });
});
