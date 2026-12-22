import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const run = promisify(execFile);

const SCRIPT = resolve(import.meta.dirname, "test-sync-pr-stack.sh");

// the script's own group list, so a group added there runs here too. each
// group is an independent process with its own temporary root, so the groups
// run concurrently and the file's wall time is its slowest group
const listed = /^ALL_GROUPS="([^"]*)"/mu.exec(readFileSync(SCRIPT, "utf8"));
if (listed === null) throw new Error(`${SCRIPT} no longer declares ALL_GROUPS`);
const GROUPS = listed[1].split(/\s+/u).filter(Boolean);

describe("PR stack synchronization regressions", () => {
  it.concurrent.each(GROUPS)(
    "should pass the %s synchronization scenarios",
    async (group) => {
      const { stdout } = await run(
        "/bin/bash",
        [SCRIPT, group],
        // a hang guard only, wide enough for a busy machine that runs every group at once
        { encoding: "utf8", timeout: 180_000 },
      );

      expect(stdout).toBe(`sync-pr-stack: ${group} passed\n`);
    },
    190_000,
  );
});
