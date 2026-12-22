import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// a WebDAV volume refuses to rename over an existing file; the flag makes the real rename fail the same way, and the counters say how often a file was staged beside its target and how many more writes to it are cut off
const volume = vi.hoisted(() => ({ refusesRename: false, staged: 0, cutsOff: 0, target: "" }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();

  return {
    ...fs,
    renameSync: (from: string, to: string): void => {
      if (volume.refusesRename && fs.existsSync(to)) throw Object.assign(new Error("EEXIST: file already exists, rename"), { code: "EEXIST" });

      fs.renameSync(from, to);
    },
    // a write cut off midway leaves the start of the text, as a dropped connection does
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>): void => {
      const [file, data] = args;

      if (typeof file === "string" && dirname(file) === dirname(volume.target) && file !== volume.target) volume.staged += 1;

      if (file !== volume.target || volume.cutsOff === 0) return fs.writeFileSync(...args);

      volume.cutsOff -= 1;
      fs.writeFileSync(file, String(data).slice(0, 2));

      throw Object.assign(new Error("EIO: i/o error, write"), { code: "EIO" });
    },
  };
});

describe("fn:replaceFile", () => {
  let folder: string;
  /** the local disk's temporary folder, which holds the backup of a write in place */
  let local: string;
  let target: string;
  let replaceFile: typeof import("./replace-file.ts").replaceFile;

  beforeEach(async () => {
    // the module remembers which devices refuse a rename, so each case starts with none
    vi.resetModules();
    ({ replaceFile } = await import("./replace-file.ts"));
    folder = mkdtempSync(join(tmpdir(), "replace-file-"));
    local = mkdtempSync(join(tmpdir(), "replace-file-local-"));
    vi.stubEnv("TMPDIR", local);
    target = join(folder, "MEMORY.mdcx");
    writeFileSync(target, "old");
    Object.assign(volume, { refusesRename: false, staged: 0, cutsOff: 0, target });
  });

  afterEach(() => {
    for (const created of [folder, local]) rmSync(created, { recursive: true, force: true });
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
    expect(readdirSync(local)).toEqual([]);
  });

  it("should stage nothing more on a volume once it has refused a rename", () => {
    volume.refusesRename = true;
    replaceFile(target, "new");
    volume.staged = 0;

    expect(replaceFile(target, Buffer.from("newer"))).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("newer");
    expect(volume.staged).toBe(0);
  });

  it("should still create a new file whole on a volume that has refused a rename", () => {
    volume.refusesRename = true;
    replaceFile(target, "new");
    volume.staged = 0;

    expect(replaceFile(join(folder, "added.mdcx"), "added")).toBe(true);
    expect(readFileSync(join(folder, "added.mdcx"), "utf8")).toBe("added");
    expect(volume.staged).toBe(1);
    expect(readdirSync(folder).sort()).toEqual(["MEMORY.mdcx", "added.mdcx"]);
  });

  it("should give the file the mode asked for", () => {
    rmSync(target);

    expect(replaceFile(target, "new", { mode: 0o600 })).toBe(true);
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("should put the old bytes back when writing in place fails midway", () => {
    volume.refusesRename = true;
    volume.cutsOff = 1;

    expect(() => replaceFile(target, "new")).toThrow("EIO");
    expect(readFileSync(target, "utf8")).toBe("old");
    expect(readdirSync(folder)).toEqual(["MEMORY.mdcx"]);
    expect(readdirSync(local)).toEqual([]);
  });

  it("should keep the old bytes and name where when they cannot be put back", () => {
    volume.refusesRename = true;
    volume.cutsOff = 2;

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
