import { describe, expect, it, vi } from "vitest";

import { applyParked, Crash, crashChild, crashOn, parkedFixture, restoreParked, snapshot, withoutLeases } from "./test-support.ts";

import type { FaultPoint } from "./apply.ts";

// the case runs a crashed apply, a killed resume, a resume, and a restore, every stream write spawning state-write, so it takes several seconds
vi.setConfig({ testTimeout: 120_000 });

const SCOPE = "works/lantern-index";

describe("crash inside a resume's rollback", () => {
  // relocation.spec covers the archive scope's rollback crashed at the same point
  it("should resume and then restore byte for byte after a kill between a stream rollback's removals and its write-backs", () => {
    const fixture = parkedFixture("crash-rollback");

    expect(() => applyParked(fixture, crashOn((point: FaultPoint) => point.scope === SCOPE && point.step === "commit" && point.path === undefined, 1))).toThrow(Crash);
    expect(crashChild(fixture, { run: "apply", scope: SCOPE, step: "rollback", operation: "write", path: `${SCOPE}/goal.md`, nth: 1 })).toBe("SIGKILL");
    expect(applyParked(fixture)).toMatchObject({ status: "locked" });
    expect(applyParked(fixture, undefined, true)).toMatchObject({ status: "applied" });
    expect(restoreParked(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });
});
