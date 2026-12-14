import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { replaceFile } from "./replace-file.ts";

// a WebDAV volume refuses to rename over an existing file; the flag makes the real rename fail the same way
const volume = vi.hoisted(() => ({ refusesRename: false, failsWriteTo: undefined as string | undefined }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();

  return {
    ...fs,
    renameSync: (from: string, to: string): void => {
      if (volume.refusesRename) throw Object.assign(new Error("EEXIST: file already exists, rename"), { code: "EEXIST" });

      fs.renameSync(from, to);
    },
    // a write cut off midway leaves the start of the text, as a dropped connection does
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>): void => {
      const [file, data] = args;

      if (file !== volume.failsWriteTo) return fs.writeFileSync(...args);

      fs.writeFileSync(file, String(data).slice(0, 2));

      throw Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" });
    },
  };
});

describe("fn:replaceFile", () => {
  let folder: string;
  let target: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "replace-file-"));
    target = join(folder, "MEMORY.mdcx");
    writeFileSync(target, "old");
    volume.refusesRename = false;
    volume.failsWriteTo = undefined;
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("should replace the file and leave no temporary file", () => {
    expect(replaceFile(target, "new")).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should leave the file and remove the temporary file when it changed since the caller read it", () => {
    expect(replaceFile(target, "new", { unchanged: () => false })).toBe(false);
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should remove the temporary file when the check throws", () => {
    const unchanged = (): boolean => {
      throw new Error("EACCES");
    };

    expect(() => replaceFile(target, "new", { unchanged })).toThrow("EACCES");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should write over the file in place on a volume that refuses the rename", () => {
    volume.refusesRename = true;

    expect(replaceFile(target, "new")).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should give the file the mode asked for", () => {
    rmSync(target);

    expect(replaceFile(target, "new", { mode: 0o600 })).toBe(true);
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("should put the old bytes back when writing in place fails midway", () => {
    volume.refusesRename = true;
    volume.failsWriteTo = target;

    expect(() => replaceFile(target, "new")).toThrow("EIO");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should check again before writing in place, leaving a file changed between the two looks", () => {
    let looks = 0;

    volume.refusesRename = true;

    expect(replaceFile(target, "new", { unchanged: () => ++looks === 1 })).toBe(false);
    expect(looks).toBe(2);
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
  });

  it("should refuse to write in place through a symbolic link at the target", () => {
    const outside = join(folder, "outside.mdcx");

    writeFileSync(outside, "outside");
    rmSync(target);
    symlinkSync(outside, target);
    volume.refusesRename = true;

    expect(() => replaceFile(target, "new")).toThrow(`${target} is a symbolic link; nothing is written through it`);
    expect(readFileSync(outside, "utf8")).toBe("outside");
    expect(readdirSync(folder).sort()).toEqual(["MEMORY.mdcx", "outside.mdcx"]);
  });
});
