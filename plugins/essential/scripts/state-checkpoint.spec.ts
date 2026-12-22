import { createHash } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createHarness, journal, overview, plugin, stream } from "./state-checkpoint/test-support.ts";

// each case runs up to ~20 hook subprocesses; single cases exceeded 5s on macOS CI
// (18 cases took 33-36s), so 30s allows over 5x headroom per case
describe("cmd:state-checkpoint", { timeout: 30_000 }, () => {
  it("should require persisted journal, task table, and overview before acknowledgement", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    const generation = harness.dirty();

    expect(
      harness.checkpoint("complete", "--generation", String(generation)).status,
    ).not.toBe(0);
    harness.write("state/journal.mdcx", journal("Verified"));
    unlinkSync(join(harness.work, "state.mdcx"));
    expect(harness.checkpoint("complete", "--generation", "2").status).not.toBe(
      0,
    );
    harness.write("state.mdcx", stream("Reconcile the task table"));
    harness.writeOverview(overview("another-stream"));

    expect(harness.checkpoint("complete", "--generation", "3").status).not.toBe(
      0,
    );
    expect(harness.readReceipt().checkpoint.generation).toBe(0);
    harness.writeOverview(overview("demo"));
    expect(harness.checkpoint("complete", "--generation", "3")).toMatchObject({
      status: 0,
    });
    expect(harness.readReceipt().checkpoint.files["state.mdcx"]).toBe(
      createHash("sha256")
        .update(stream("Reconcile the task table"))
        .digest("hex"),
    );
  });

  it("should acknowledge a checkpoint beside legacy root documents, leaving them byte-identical", async (context) => {
    const harness = await createHarness(context);
    writeFileSync(join(harness.stateRoot, "overview.md"), "# Legacy overview\n");
    writeFileSync(join(harness.stateRoot, "actors.md"), "# Legacy actors\n");
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));
    harness.write("state.mdcx", stream("Reconcile the task table"));
    harness.writeOverview(overview("demo"));

    expect(harness.checkpoint("complete", "--generation", "3")).toMatchObject({ status: 0 });
    expect(readFileSync(join(harness.stateRoot, "overview.md"), "utf8")).toBe("# Legacy overview\n");
    expect(readFileSync(join(harness.stateRoot, "actors.md"), "utf8")).toBe("# Legacy actors\n");
  });

  it("should reject malformed and outdated generation acknowledgements without clearing pending work", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));

    for (const generation of ["-1", "1.5", "1"]) {
      expect(
        harness.checkpoint("complete", "--generation", generation).status,
      ).not.toBe(0);
    }

    expect(harness.readReceipt()).toMatchObject({
      generation: 2,
      checkpoint: { generation: 0 },
    });
    expect(JSON.parse(harness.hook("Stop").stdout)).toMatchObject({
      decision: "block",
    });
  });

  it("should reject a foreign lease token without altering the pending generation", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();

    const result = harness.run(join(plugin, "scripts/state-checkpoint.ts"), [
      "dirty",
      "--work-dir",
      harness.work,
      "--token",
      "foreign",
      "--session",
      harness.session,
      "--reason",
      "unauthorized",
    ]);

    expect(result.status).not.toBe(0);
    expect(harness.readReceipt()).toMatchObject({
      generation: 1,
      checkpoint: { generation: 0 },
    });
  });

  it("should record a write beside a macOS AppleDouble sidecar of a checkpoint record", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    const key = createHash("sha256").update(harness.session).digest("hex");
    // AppleDouble metadata: a binary header, never a JSON record
    writeFileSync(join(harness.work, "state/checkpoints", `._${key}.json`), Buffer.from([0, 5, 22, 7, 0, 2, 0, 0]));

    harness.write("state.mdcx", stream("Beside a sidecar"));

    expect(harness.readReceipt().generation).toBe(1);
  });

  it("should bind only the owned stream row, ignoring other streams and other entities linking into the work", async (context) => {
    const harness = await createHarness(context);
    harness.writeOverview(overview("demo", "other"));
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));
    const first = harness.checkpoint("complete", "--generation", "2");

    expect(first.status, first.stderr).toBe(0);
    const owned = harness.readReceipt().checkpoint.overview_row_sha256;

    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified", "Revised"));
    harness.writeOverview(
      overview("demo", "other").replace(
        "nextAction: Write the per-kind fixtures, state: works/other/",
        "nextAction: Another stream moved on, state: works/other/",
      ),
    );
    expect(harness.checkpoint("complete", "--generation", "4").status).toBe(0);
    expect(harness.readReceipt().checkpoint.overview_row_sha256).toBe(owned);

    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified", "Revised", "Moved"));
    harness.writeOverview(
      overview("demo", "other").replace(
        "nextAction: Write the per-kind fixtures, state: works/demo/",
        "nextAction: Owned stream moved on, state: works/demo/",
      ),
    );
    expect(harness.checkpoint("complete", "--generation", "6").status).toBe(0);
    expect(harness.readReceipt().checkpoint.overview_row_sha256).not.toBe(
      owned,
    );
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
  });

  // one row per refusal: two rows claiming the owned stream, a document the codec rejects, and a legacy predecessor of a work document (absent or present successor) and of the overview
  it("should refuse acknowledgement over each invalid persisted state without advancing the checkpoint", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.dirty();
    harness.write("state/journal.mdcx", journal("Verified"));
    const state = join(harness.work, "state.mdcx");
    const original = readFileSync(state, "utf8");
    const legacy = (path: string, removed?: string) => (): (() => void) => {
      writeFileSync(path, "# Legacy\n");
      const kept = removed === undefined ? undefined : readFileSync(removed);
      if (removed !== undefined) unlinkSync(removed);
      return () => {
        unlinkSync(path);
        if (removed !== undefined && kept !== undefined) writeFileSync(removed, kept);
      };
    };
    const rows: readonly (readonly [string, () => () => void, number | null, string])[] = [
      ["an ambiguous owned overview row", () => {
        harness.writeOverview(overview("demo", "other").replace("state: works/other/state.mdcx", "state: works/demo/state.mdcx"));
        return () => harness.writeOverview(overview("demo"));
      }, null, ""],
      ["a codec-invalid state document", () => {
        writeFileSync(state, stream("Reconcile").replace("phase: completed", "phase: unknown"));
        return () => writeFileSync(state, original);
      }, null, "schema_violation"],
      ["a legacy state.md without its successor", legacy(join(harness.work, "state.md"), state), 6, ""],
      ["a legacy overview.md without its successor", legacy(join(harness.stateRoot, "overview.md"), join(harness.stateRoot, "overview.mdcx")), null, "missing checkpoint file overview.mdcx"],
    ];

    for (const [name, apply, exitCode, reason] of rows) {
      const restore = apply();
      const result = harness.checkpoint("complete", "--generation", "2");
      restore();

      expect(exitCode === null ? result.status !== 0 : result.status === exitCode, `${name}: ${result.stderr}`).toBe(true);
      expect(result.stderr, name).toContain(reason);
      expect(harness.readReceipt().checkpoint.generation, name).toBe(0);
    }

    expect(harness.checkpoint("complete", "--generation", "2")).toMatchObject({ status: 0 });
  });

  it("should report a marked checkpoint only for a write by the session that owns the stream", async (context) => {
    const harness = await createHarness(context);

    expect(harness.write("state.mdcx", stream("Before registration"))).toMatchObject({ checkpoint: "untracked" });

    harness.track();

    expect(harness.write("state.mdcx", stream("After registration"))).toMatchObject({ checkpoint: "pending" });
    expect(harness.write("state.mdcx", stream("After registration"))).toMatchObject({ checkpoint: "unchanged" });
  });

  it("should checkpoint appended current journal segments while the index is unchanged", async (context) => {
    const harness = await createHarness(context);
    const index = journal("Opened segment 001");
    harness.write("state/journal.mdcx", index);
    harness.write("state/001-journal.mdcx", journal());
    harness.track();
    harness.write("state/001-journal.mdcx", journal("Verified"));

    const result = harness.checkpoint("complete", "--generation", "1");

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(harness.work, "state/journal.mdcx"), "utf8")).toBe(
      index,
    );
    expect(
      harness.readReceipt().checkpoint.files["state/001-journal.mdcx"],
    ).toBe(createHash("sha256").update(journal("Verified")).digest("hex"));
  });

  it("should acknowledge a first journal write and subsequent rollover to a new segment", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    harness.write("state/journal.mdcx", journal("Verified"));

    expect(harness.checkpoint("complete", "--generation", "1")).toMatchObject({
      status: 0,
    });
    harness.dirty();
    harness.write("state/001-journal.mdcx", journal("Continued"));

    const result = harness.checkpoint("complete", "--generation", "3");

    expect(result.status, result.stderr).toBe(0);
    expect(
      harness.readReceipt().checkpoint.files["state/001-journal.mdcx"],
    ).toBe(createHash("sha256").update(journal("Continued")).digest("hex"));
    expect(harness.hook("Stop")).toMatchObject({ status: 0, stdout: "" });
  });

  it("should preserve a state-write caller's custom TTL across nested checkpoint writes", async (context) => {
    const harness = await createHarness(context);
    harness.track();
    // a minute differs from the default half hour; bound expiry by the actual call
    const ttl = 60;
    const before = Math.floor(Date.now() / 1000);

    harness.write("state.mdcx", stream("Revise the state"), "--ttl", String(ttl));

    const after = Math.floor(Date.now() / 1000);
    const lease = JSON.parse(
      readFileSync(join(harness.work, "lease.json"), "utf8"),
    ) as { expires_at_epoch: number };

    expect(lease.expires_at_epoch).toBeGreaterThanOrEqual(before + ttl);
    expect(lease.expires_at_epoch).toBeLessThanOrEqual(after + ttl);
    expect(harness.readReceipt().generation).toBe(1);
  });
});
