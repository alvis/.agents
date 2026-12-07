import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { encodeDocument } from "../../../scripts/state-codec.ts";
import { FIXTURE_ROOT, PLANNED_AT } from "./migration/kinds/test-support.ts";
import { lease, scratch, snapshot, withoutLeases } from "./migration/test-support.ts";

// every guarded mutation spawns a lease heartbeat and every stream write spawns state-write, so one round trip takes tens of seconds
vi.setConfig({ testTimeout: 180_000 });

const CLI = resolve(import.meta.dirname, "migrate-state");

/**
 * runs the command line
 * @param args verb and flags
 * @returns exit code and parsed stdout
 */
function cli(...args: readonly string[]): { readonly code: number | null; readonly out: Record<string, unknown>; readonly stderr: string } {
  const completed = spawnSync(CLI, args, { encoding: "utf8" });
  let out: Record<string, unknown> = {};

  try {
    out = JSON.parse(completed.stdout) as Record<string, unknown>;
  } catch {
    // usage errors print nothing on stdout
  }

  return { code: completed.status, out, stderr: completed.stderr };
}

/**
 * the synthetic legacy root with the owner lease held on `lantern-index`
 * @param name scratch name
 * @returns paths, the owner token, the shared flags, and the pristine snapshot
 */
function fixture(name: string) {
  const base = scratch(name);
  const root = join(base, "state");
  const backupDir = join(base, "backup");
  const statesParent = join(base, "states-parent");

  cpSync(FIXTURE_ROOT, root, { recursive: true });
  // a lane with no state file blocks the global scope, which the round trip needs committed
  rmSync(join(root, "works/lantern-lane"), { recursive: true });
  mkdirSync(statesParent, { recursive: true });
  writeFileSync(
    join(root, "actors.mdcx"),
    encodeDocument("actors", {
      attributes: { schema: "essential.state/v1", updated: PLANNED_AT },
      blocks: [{ type: "actor", ref: "owner", attributes: { party: "human", name: "Repository owner", authority: "Approves charters" }, body: "The owner." }],
    }),
  );

  const token = String(lease("acquire", "--work-dir", join(root, "works/lantern-index"), "--capability", "essential:doctor").token);
  const shared = ["--state-dir", root, "--backup-dir", backupDir, "--states-parent", statesParent];

  return { root, backupDir, token, shared, pristine: snapshot(root, withoutLeases) };
}

describe("migrate-state", () => {
  it("should plan, refuse another digest, apply the approved one, verify, and restore byte for byte", () => {
    const { root, token, shared, pristine } = fixture("cli");
    const owner = ["--owner-work", "lantern-index", "--token", token];

    const planned = cli("plan", ...shared, "--planned-at", PLANNED_AT);
    const digest = String(planned.out.planDigest);

    expect(planned).toMatchObject({ code: 0, out: { status: "planned", planDigest: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(snapshot(root, withoutLeases)).toEqual(pristine);

    expect(cli("apply", ...shared, ...owner, "--acquire", "--approve", "0".repeat(64))).toMatchObject({ code: 3, out: { status: "approval_mismatch" } });
    expect(cli("apply", ...shared, ...owner, "--acquire", "--approve", digest)).toMatchObject({ code: 0, out: { status: "applied" } });
    expect(existsSync(join(root, "archive/harbor-sketch/state.mdcx"))).toBe(true);

    const verified = cli("verify", ...shared);

    expect(verified).toMatchObject({ code: 0, out: { status: "verified", scopes: [], actors: "matches" } });
    // the fixture's navigation header fields stay raw, so the census counts them by reason
    expect(verified.out.history).toMatchObject({ raw: { "recomputed-field": expect.any(Number) } });

    expect(cli("restore", ...shared, ...owner, "--approve", String(verified.out.manifestDigest))).toMatchObject({ code: 0, out: { status: "restored" } });
    expect(snapshot(root, withoutLeases)).toEqual(pristine);
  });

  it("should refuse a backup directory inside the state root", () => {
    const { root } = fixture("cli-inside");

    expect(cli("plan", "--state-dir", root, "--backup-dir", join(root, "backup"), "--states-parent", join(root, "..", "states-parent"))).toMatchObject({
      code: 2,
      out: { status: "invalid" },
    });
    expect(existsSync(join(root, "backup"))).toBe(false);
  });

  it("should plan a root with no legacy state document as nothing to migrate and apply it as a no-op without a lease", () => {
    const base = scratch("cli-no-stream");
    const root = join(base, "state");
    const shared = ["--state-dir", root, "--backup-dir", join(base, "backup"), "--states-parent", join(base, "states-parent")];

    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "cache.db"), "synthetic cache");
    writeFileSync(join(root, "._cache.db"), "synthetic resource fork");
    const pristine = snapshot(root, withoutLeases);

    const planned = cli("plan", ...shared, "--planned-at", PLANNED_AT);

    expect(planned).toMatchObject({ code: 0, out: { status: "nothing_to_migrate", scopes: [] } });
    expect(planned.out).not.toHaveProperty("actors");
    expect(cli("apply", ...shared, "--approve", String(planned.out.planDigest))).toMatchObject({ code: 0, out: { status: "nothing_to_migrate" } });
    expect(snapshot(root, withoutLeases)).toEqual(pristine);
  });

  it("should refuse to apply a plan that migrates scopes without the owner's lease", () => {
    const { root, shared, pristine } = fixture("cli-no-owner");
    const planned = cli("plan", ...shared, "--planned-at", PLANNED_AT);

    expect(cli("apply", ...shared, "--approve", String(planned.out.planDigest))).toMatchObject({ code: 2, out: { status: "invalid" } });
    expect(snapshot(root, withoutLeases)).toEqual(pristine);
  });

  it("should exit 2 with usage on an unknown verb or a missing flag", () => {
    // a usage error prints nothing on stdout; an owner without its token is one, never a lease-free apply
    const usage = [
      cli("migrate", "--state-dir", "/nonexistent"),
      cli("apply", "--state-dir", "/nonexistent"),
      cli("apply", "--state-dir", "/nonexistent", "--backup-dir", "/nonexistent", "--approve", "0".repeat(64), "--owner-work", "alpha"),
    ];

    expect(usage.map(({ code, out }) => ({ code, out }))).toEqual([
      { code: 2, out: {} },
      { code: 2, out: {} },
      { code: 2, out: {} },
    ]);
  });
});
