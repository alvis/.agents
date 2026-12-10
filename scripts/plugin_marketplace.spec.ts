import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createTemporaryDirectory,
  removeTemporaryDirectory,
} from "./test-support.ts";
import { HARNESS_ROOT_VARIABLES } from "./harness_contract.ts";

const essentialPluginDirectory = resolve(
  import.meta.dirname,
  "../plugins/essential",
);

describe("essential Stop hook", () => {
  it("should allow Stop without owned work or with malformed input", async () => {
    const temporary = await createTemporaryDirectory("stop-unowned-");
    try {
      const environment: NodeJS.ProcessEnv = { ...process.env };
      for (const name of HARNESS_ROOT_VARIABLES) delete environment[name];
      environment.PLUGIN_ROOT = essentialPluginDirectory;
      environment.TMPDIR = temporary;
      for (const input of [
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: "essential-unregistered",
          cwd: temporary,
          stop_hook_active: false,
        }),
        "not json",
      ]) {
        expect(
          spawnSync(
            "/bin/bash",
            [
              join(essentialPluginDirectory, "hooks/scripts/stop-first"),
              join(essentialPluginDirectory, "hooks/STOP.md"),
            ],
            { encoding: "utf8", env: environment, input },
          ),
        ).toMatchObject({ status: 0, stdout: "" });
      }
    } finally {
      await removeTemporaryDirectory(temporary);
    }
  });
});
