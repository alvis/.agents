import { beforeAll, describe, expect, it, vi } from "vitest";

import { selectsPoint } from "./crash-runner.ts";
import {
  applyParked,
  Crash,
  crashChild,
  crashOn,
  firstAndLast,
  parkedFixture,
  restoreParked,
  snapshot,
  withoutLeases,
} from "./test-support.ts";

import type { FaultPoint } from "./apply.ts";

// each case runs a crashed apply, a killed resume, a resume, and a restore, every mutation spawning lease and replace-file shells, so one case takes tens of seconds
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const SCOPES = ["works/lantern-index", "archive/harbor-sketch"] as const;
const OPERATIONS = ["remove", "write"] as const;

/**
 * a hook that crashes a scope at its commit step's start, leaving it interrupted for a resume to roll back
 * @param scope the scope
 * @returns the hook
 */
function atCommit(scope: string): (point: FaultPoint) => void {
  return crashOn((point: FaultPoint) => point.scope === scope && point.step === "commit" && point.path === undefined, 1);
}

describe("crash inside a resume's rollback", () => {
  const recorded = new Map<string, FaultPoint[]>();

  beforeAll(() => {
    for (const scope of SCOPES) {
      const fixture = parkedFixture("crash-rollback-record");
      const points: FaultPoint[] = [];

      expect(() => applyParked(fixture, atCommit(scope))).toThrow(Crash);
      applyParked(fixture, (point) => void points.push(point));
      recorded.set(scope, points);
    }
  });

  it.each(SCOPES.flatMap((scope) => OPERATIONS.map((operation) => [scope, operation] as const)))(
    "should resume and then restore byte for byte after a rollback of %s crashed on its first and last %s",
    (scope, operation) => {
      const ordinals = firstAndLast(recorded.get(scope)!, (point) => selectsPoint({ scope, step: "rollback", operation }, point));

      expect(ordinals.length).toBeGreaterThan(0);

      for (const nth of ordinals) {
        const fixture = parkedFixture("crash-rollback");

        expect(() => applyParked(fixture, atCommit(scope))).toThrow(Crash);
        expect(crashChild(fixture, { run: "apply", scope, step: "rollback", operation, nth })).toBe("SIGKILL");
        expect(applyParked(fixture)).toMatchObject({ status: "locked" });
        expect(applyParked(fixture, undefined, true)).toMatchObject({ status: "applied" });
        expect(restoreParked(fixture)).toMatchObject({ status: "restored" });
        expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
      }
    },
  );
});
