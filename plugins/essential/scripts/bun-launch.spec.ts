import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

const ESSENTIAL = resolve(import.meta.dirname, "..");

// the launch every Essential entry point uses; plugins/essential/references/state-model.md#runtime owns why
const FORCED_SHEBANG = "#!/usr/bin/env -S bun --install=force";

// a `bun` word in command position: line start, after a command separator or `$(`, or after
// `exec`, optionally behind `NAME=value` environment assignments
const BUN_COMMAND = /(?:^|[;&|(]|\$\(|\bexec)\s*(?:\w+=\S*\s+)*bun(?=\s|$)(.*)$/;

/**
 * lists every regular file under a directory
 * @param directory directory to walk
 * @returns absolute file paths
 */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.split("/").includes("node_modules"))
    .map((entry) => join(entry.parentPath, entry.name));
}

// a process launch whose program is `bun`, capturing its argument list up to the closing bracket
const BUN_SPAWN = /(?:\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*"bun"\s*,\s*\[|\bBun\.spawn(?:Sync)?\(\s*\[\s*"bun"\s*,?)([^\]]*)/g;

// specs and their helpers launch Bun only inside the repository's own test run, never from a shipped entry point
const TEST_FILE = /(?:\.spec\.ts|\/test-support\.ts)$/;

/**
 * finds each command-position `bun` that does not force auto-install
 * @param lines the lines to read as commands
 * @param at formats a 0-based line index as `<path>:<line>`
 * @returns `<path>:<line>` of each unforced command
 */
function unforcedCommands(lines: readonly { readonly text: string; readonly index: number }[], at: (index: number) => string): string[] {
  return lines.flatMap(({ text, index }) => {
    const launch = BUN_COMMAND.exec(text);

    return launch && !launch[1]!.trimStart().startsWith("--install=force") ? [at(index)] : [];
  });
}

/**
 * the lines inside fenced code blocks of a Markdown file
 * @param lines the file's lines
 * @returns each fenced line with its 0-based index
 */
function fencedLines(lines: readonly string[]): { text: string; index: number }[] {
  let fenced = false;

  return lines.flatMap((text, index) => {
    if (/^\s*(?:```|~~~)/.test(text)) {
      fenced = !fenced;

      return [];
    }

    return fenced ? [{ text, index }] : [];
  });
}

/**
 * finds every way an Essential executable, shipped TypeScript, or documented command launches Bun without forcing auto-install
 * @returns `<path>:<line>` of each unforced launch
 */
function unforcedLaunches(): string[] {
  return filesUnder(ESSENTIAL).flatMap((file) => {
    const source = readFileSync(file, "utf8");
    const lines = source.split("\n");
    const shebang = lines[0]!;
    const at = (index: number): string => `${relative(ESSENTIAL, file)}:${index + 1}`;

    if (file.endsWith(".md")) return unforcedCommands(fencedLines(lines), at);
    if (file.endsWith(".ts") && !TEST_FILE.test(file)) {
      const spawns = [...source.matchAll(BUN_SPAWN)].filter((launch) => !launch[1]!.trimStart().startsWith('"--install=force"'));
      const shebangs = shebang.startsWith("#!") && /\bbun\b/.test(shebang) && shebang !== FORCED_SHEBANG ? [at(0)] : [];

      return [...shebangs, ...spawns.map((launch) => at(source.slice(0, launch.index).split("\n").length - 1))];
    }
    if (!shebang.startsWith("#!")) return [];
    if (/\bbun\b/.test(shebang)) return shebang === FORCED_SHEBANG ? [] : [at(0)];
    if (!/\b(?:ba)?sh\b/.test(shebang)) return [];

    return unforcedCommands(lines.map((text, index) => ({ text, index })), at);
  });
}

describe("Essential Bun launches", () => {
  it("should force auto-install in every Bun shebang, shell command, shipped spawn, and documented command", () => {
    expect(unforcedLaunches()).toEqual([]);
  });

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
