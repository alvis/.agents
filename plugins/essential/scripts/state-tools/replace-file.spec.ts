import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { replaceFile } from "./replace-file.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const folders: string[] = [];

  return {
    ...fs,
    // the module remembers which devices refuse a rename, so each folder counts as a device of its own and no test meets another's refusal
    lstatSync: ((path: string, options: { readonly throwIfNoEntry: false }) => {
      const stats = fs.lstatSync(path, options);

      if (!folders.includes(dirname(path))) folders.push(dirname(path));

      return stats && Object.assign(stats, { dev: folders.indexOf(dirname(path)) });
    }) as typeof fs.lstatSync,
    renameSync: vi.fn(fs.renameSync),
    writeFileSync: vi.fn(fs.writeFileSync),
  } satisfies Partial<typeof import("node:fs")>;
});

/**
 * a folder holding the file to replace, and the local disk's temporary folder, which holds the backup of a write in place
 * @returns both folders and the file
 */
function volume(): { readonly folder: string; readonly local: string; readonly target: string } {
  const folder = mkdtempSync(join(tmpdir(), "replace-file-"));
  const local = mkdtempSync(join(tmpdir(), "replace-file-local-"));
  const target = join(folder, "MEMORY.mdcx");

  onTestFinished(() => {
    for (const created of [folder, local]) rmSync(created, { recursive: true, force: true });
  });
  vi.stubEnv("TMPDIR", local);
  writeFileSync(target, "old");

  return { folder, local, target };
}

/** makes the next rename fail as a WebDAV volume's does, which refuses to rename over an existing file */
function refuseRename(): void {
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw Object.assign(new Error("EEXIST: file already exists, rename"), { code: "EEXIST" });
  });
}

/**
 * cuts off the next writes to a file midway, leaving the start of the text as a dropped connection does
 * @param target the file
 * @param times how many writes to cut off
 */
function cutOffWrites(target: string, times: number): void {
  const write = vi.mocked(writeFileSync).getMockImplementation() as typeof writeFileSync;
  const cut: unknown[] = [];

  vi.mocked(writeFileSync).mockImplementation((path, data, options) => {
    if (path !== target || cut.length === times) return write(path, data, options);

    cut.push(data);
    write(path, String(data).slice(0, 2));

    throw Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" });
  });
}

/**
 * counts the files staged beside a target so far
 * @param target the file
 * @returns how many writes went to another file of its folder
 */
function stagedBeside(target: string): number {
  return vi.mocked(writeFileSync).mock.calls.filter(([path]) => path !== target && dirname(String(path)) === dirname(target)).length;
}

describe("fn:replaceFile", () => {
  it("should replace the file and leave no temporary file", () => {
    const { folder, target } = volume();

    expect(replaceFile(target, "new")).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should leave the file and remove the temporary file when it changed since the caller read it", () => {
    const { folder, target } = volume();

    expect(replaceFile(target, "new", { unchanged: () => false })).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should remove the temporary file when the check throws", () => {
    const { folder, target } = volume();
    const unchanged = (): boolean => {
      throw new Error("EACCES");
    };

    expect(() => replaceFile(target, "new", { unchanged })).toThrow("EACCES");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should write over the file in place on a volume that refuses the rename", () => {
    const { folder, local, target } = volume();

    refuseRename();

    expect(replaceFile(target, "new")).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
    expect(readdirSync(local)).toEqual([]);
  });

  it("should stage nothing more on a volume once it has refused a rename", () => {
    const { target } = volume();

    refuseRename();
    replaceFile(target, "new");

    const staged = stagedBeside(target);

    expect(replaceFile(target, Buffer.from("newer"))).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("newer");
    expect(stagedBeside(target)).toBe(staged);
  });

  it("should still create a new file whole on a volume that has refused a rename", () => {
    const { folder, target } = volume();

    refuseRename();
    replaceFile(target, "new");

    const staged = stagedBeside(target);

    expect(replaceFile(join(folder, "added.mdcx"), "added")).toBe(true);
    expect(readFileSync(join(folder, "added.mdcx"), "utf8")).toBe("added");
    expect(stagedBeside(target)).toBe(staged + 1);
    expect(readdirSync(folder).sort()).toEqual(["MEMORY.mdcx", "added.mdcx"]);
  });

  it("should give the file the mode asked for", () => {
    const { target } = volume();

    rmSync(target);

    expect(replaceFile(target, "new", { mode: 0o600 })).toBe(true);
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("should put the old bytes back when writing in place fails midway", () => {
    const { folder, local, target } = volume();

    refuseRename();
    cutOffWrites(target, 1);

    expect(() => replaceFile(target, "new")).toThrow("EIO");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
    expect(readdirSync(local)).toEqual([]);
  });

  it("should keep the old bytes and name where when they cannot be put back", () => {
    const { target } = volume();

    refuseRename();
    cutOffWrites(target, 2);

    const message = (() => {
      try {
        replaceFile(target, "new");
      } catch (exception) {
        return (exception as Error).message;
      }

      return "";
    })();
    const backup = /previous bytes are kept at (.+)$/.exec(message)?.[1] as string;

    expect(message).toContain("EIO");
    expect(readFileSync(backup, "utf8")).toBe("old");
    expect(statSync(backup).mode & 0o777).toBe(0o600);
  });

  it("should check again before writing in place, leaving a file changed between the two looks", () => {
    const { folder, target } = volume();
    const unchanged = vi.fn(() => false).mockReturnValueOnce(true);

    refuseRename();

    expect(replaceFile(target, "new", { unchanged })).toBe(false);
    expect(unchanged).toHaveBeenCalledTimes(2);
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should refuse to write in place through a symbolic link at the target", () => {
    const { folder, target } = volume();
    const outside = join(folder, "outside.mdcx");

    writeFileSync(outside, "outside");
    rmSync(target);
    symlinkSync(outside, target);
    refuseRename();

    expect(() => replaceFile(target, "new")).toThrow(`${target} is a symbolic link; nothing is written through it`);
    expect(readFileSync(outside, "utf8")).toBe("outside");
    expect(readdirSync(folder).sort()).toEqual(["MEMORY.mdcx", "outside.mdcx"]);
  });
});
