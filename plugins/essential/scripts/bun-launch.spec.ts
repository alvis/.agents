import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it, onTestFinished } from "vitest";

const ESSENTIAL = resolve(import.meta.dirname, "..");

describe("Essential Bun launches", () => {
  it("should resolve versioned imports when a node_modules directory sits above the plugin", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "essential-bun-launch-"));

    onTestFinished(() => rmSync(sandbox, { recursive: true, force: true }));

    const plugin = join(sandbox, "essential");

    mkdirSync(join(sandbox, "node_modules"));
    for (const part of ["references", "scripts", "skills/doctor/scripts"]) cpSync(join(ESSENTIAL, part), join(plugin, part), { recursive: true });

    // with no scope the doctor loads every module, zod included, then exits 2 for usage
    const launched = spawnSync(join(plugin, "skills/doctor/scripts/state-doctor"), [], { cwd: sandbox, encoding: "utf8" });

    expect(launched.status).toBe(2);
  });
});
