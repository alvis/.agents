import { beforeAll, describe, expect, it, vi } from "vitest";

import { selectsMutation } from "./crash-runner.ts";
import {
  applyParked,
  crashChild,
  firstAndLast,
  PARKED_SCOPES,
  parkedFixture,
  restoreParked,
  snapshot,
  withoutLeases,
} from "./test-support.ts";

import type { FileMutation } from "./writer.ts";

// each case runs an apply, a killed restore, and a second restore, every mutation spawning lease and replace-file shells, so one case takes tens of seconds
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const OPERATIONS = ["remove", "write"] as const;

describe("crash inside a restore", () => {
  let recorded: FileMutation[] = [];

  beforeAll(() => {
    const fixture = parkedFixture("crash-restore-record");
    const mutations: FileMutation[] = [];

    applyParked(fixture);
    restoreParked(fixture, (mutation) => void mutations.push(mutation));
    recorded = mutations;
  });

  it.each(PARKED_SCOPES.flatMap((scope) => OPERATIONS.map((operation) => [scope, operation] as const)))(
    "should restore byte for byte after a restore of %j crashed on its first and last %s",
    (scope, operation) => {
      const ordinals = firstAndLast(recorded, (mutation) => selectsMutation({ scope, operation }, mutation));

      expect(ordinals.length).toBeGreaterThan(0);

      for (const nth of ordinals) {
        const fixture = parkedFixture("crash-restore");

        expect(applyParked(fixture)).toMatchObject({ status: "applied" });
        expect(crashChild(fixture, { run: "restore", scope, operation, nth })).toBe("SIGKILL");
        expect(restoreParked(fixture)).toMatchObject({ status: "locked" });
        expect(restoreParked(fixture, undefined, true)).toMatchObject({ status: "restored" });
        expect(snapshot(fixture.root, withoutLeases)).toEqual(fixture.pristine);
      }
    },
  );
});
