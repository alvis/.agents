import { describe, expect, it, vi } from "vitest";

import { applyParked, crashChild, parkedFixture, restoreParked, snapshot, withoutLeases } from "./test-support.ts";

import type { FileMutation } from "./writer.ts";

// each case runs an apply, a killed restore, and a second restore, every stream write spawning state-write, so one case takes several seconds
vi.setConfig({ testTimeout: 120_000 });

// restore resets the global scope, then the archive scope (moving the parked stream back), then the live stream, then actors.mdcx
const CASES: readonly (readonly [string, string, FileMutation["operation"], string])[] = [
  ["a stream's removals done and its write-backs not, the parked stream already back in its folder", "works/lantern-index", "write", "works/lantern-index/goal.md"],
  ["actors.mdcx unwritten inside the actors lock the restore marked", "", "write", "actors.mdcx"],
];

describe("crash inside a restore", () => {
  it.each(CASES)("should restore byte for byte after a kill leaves %s", (_, scope, operation, path) => {
    const fixture = parkedFixture("crash-restore");

    expect(applyParked(fixture)).toMatchObject({ status: "applied" });
    expect(crashChild(fixture, { run: "restore", scope, operation, path, nth: 1 })).toBe("SIGKILL");
    expect(restoreParked(fixture)).toMatchObject({ status: "locked" });
    expect(restoreParked(fixture, undefined, true)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });
});
