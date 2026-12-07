import { beforeAll, describe, expect, it, vi } from "vitest";

import { selectsPoint } from "./crash-runner.ts";
import { applyParked, crashChild, firstAndLast, parkedFixture, restoreParked, snapshot, withoutLeases } from "./test-support.ts";

import type { FaultPoint } from "./apply.ts";
import type { Step } from "./restore.ts";

// each case runs a killed apply, a resume, and a restore, every mutation spawning lease and replace-file shells, so one case takes tens of seconds
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

/** every step that mutates files in some parked-fixture scope */
const CASES: readonly (readonly [string, Step])[] = [
  ["works/lantern-index", "mark"],
  ["works/lantern-index", "retain"],
  ["works/lantern-index", "retire"],
  ["works/lantern-index", "commit"],
  ["works/lantern-index", "seal"],
  ["archive/harbor-sketch", "mark"],
  ["archive/harbor-sketch", "retain"],
  ["archive/harbor-sketch", "retire"],
  ["archive/harbor-sketch", "commit"],
  ["archive/harbor-sketch", "seal"],
  ["", "retire"],
  ["", "commit"],
];

describe("crash inside an apply step", () => {
  let recorded: FaultPoint[] = [];

  beforeAll(() => {
    const points: FaultPoint[] = [];

    applyParked(parkedFixture("crash-apply-record"), (point) => void points.push(point));
    recorded = points;
  });

  it.each(CASES)("should resume and then restore byte for byte after a crash on the first and last mutation in %j at %s", (scope, step) => {
    const ordinals = firstAndLast(recorded, (point) => selectsPoint({ scope, step }, point));

    expect(ordinals.length).toBeGreaterThan(0);

    for (const nth of ordinals) {
      const fixture = parkedFixture("crash-apply");

      expect(crashChild(fixture, { run: "apply", scope, step, nth })).toBe("SIGKILL");
      expect(applyParked(fixture)).toMatchObject({ status: "locked" });
      expect(applyParked(fixture, undefined, true)).toMatchObject({ status: "applied" });
      expect(restoreParked(fixture)).toMatchObject({ status: "restored" });
      expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
    }
  });
});
