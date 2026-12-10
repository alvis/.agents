import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

const ESSENTIAL = resolve(import.meta.dirname, "..");

describe("Essential Bun launches", () => {
  it("should resolve versioned imports when a node_modules directory sits above the plugin", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "essential-bun-launch-"));

    try {
      const plugin = join(sandbox, "essential");

      mkdirSync(join(sandbox, "node_modules"));
      for (const part of ["references", "scripts", "skills/doctor/scripts"]) cpSync(join(ESSENTIAL, part), join(plugin, part), { recursive: true });

      // with no verb the migration loads every module, zod included, then exits 2 for usage
      const launched = spawnSync(join(plugin, "skills/doctor/scripts/migrate-state"), [], { cwd: sandbox, encoding: "utf8" });

      expect(launched.status).toBe(2);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
