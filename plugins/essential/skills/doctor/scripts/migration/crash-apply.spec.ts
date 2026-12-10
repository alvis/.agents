import { describe, expect, it, vi } from "vitest";

import { applyParked, crashChild, parkedFixture, restoreParked, snapshot, withoutLeases } from "./test-support.ts";

import type { Step } from "./restore.ts";

// each case runs a killed apply, a resume, and a restore, every stream write spawning state-write, so one case takes several seconds
vi.setConfig({ testTimeout: 120_000 });

// a kill at a step's first mutation leaves what a crash at the step's start leaves, which apply.spec and relocation.spec cover in-process;
// a kill mid-step leaves a half-done step, and only a kill can interrupt a commit, whose writers roll a thrown write back themselves
const CASES: readonly (readonly [string, string, Step, string])[] = [
  ["retained copies written and all but one legacy file retired", "works/lantern-index", "retire", "works/lantern-index/state/sync.md"],
  ["a stream transaction's children and checkpoints written under the crashed commit's lease, its root not", "works/lantern-index", "commit", "works/lantern-index/state.mdcx"],
  ["a relocated scope's guarded commit written but for its root", "archive/harbor-sketch", "commit", "archive/harbor-sketch/state.mdcx"],
];

describe("crash inside an apply step", () => {
  it.each(CASES)("should resume and then restore byte for byte after a kill leaves %s", (_, scope, step, path) => {
    const fixture = parkedFixture("crash-apply");

    expect(crashChild(fixture, { run: "apply", scope, step, path, nth: 1 })).toBe("SIGKILL");
    expect(applyParked(fixture)).toMatchObject({ status: "locked" });
    expect(applyParked(fixture, undefined, true)).toMatchObject({ status: "applied" });
    expect(restoreParked(fixture)).toMatchObject({ status: "restored" });
    expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
  });
});
