import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { heartbeat, startEmbed, withLock } from "./qmd-index.ts";
import { age, CASE_TIMEOUT_MS, deadPid, ensured, fresh, PREFIX } from "./qmd-index-test-support.ts";

import type { ChildProcess } from "node:child_process";

// the in-process lock and embed tests steer these at the race points; every other call passes through
vi.mock("node:fs", async (importOriginal) => {
  const filesystem = await importOriginal<typeof import("node:fs")>();
  return {
    ...filesystem,
    renameSync: vi.fn(filesystem.renameSync),
    statSync: vi.fn(filesystem.statSync),
  };
});
vi.mock("node:child_process", async (importOriginal) => {
  const childProcess = await importOriginal<typeof import("node:child_process")>();
  return { ...childProcess, spawn: vi.fn(childProcess.spawn) };
});
// the real filesystem, for the moves another run would make at a race point
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");

describe("cmd:qmd-index", { timeout: CASE_TIMEOUT_MS }, () => {
  describe("lock", () => {
    // a live process that is not this test, standing in for another qmd-index run
    function liveHolder(): number {
      const child = spawn("sleep", ["60"], { stdio: "ignore" });
      onTestFinished(() => {
        child.kill();
      });
      expect(child.pid).toBeGreaterThan(0);
      return child.pid as number;
    }

    it("should never evict a live holder whose lock is fresh, and report the index busy", () => {
      const sandbox = fresh();
      const lock = sandbox.lockDir();
      const holder = liveHolder();
      writeFileSync(join(lock, "pid"), String(holder));

      const run = sandbox.run("ensure", { QMD_INDEX_LOCK_WAIT_MS: "0" });

      expect(run.code).toBe(0);
      expect(run.out).toEqual({ status: "unavailable", mode: null, reason: expect.stringMatching(/^index busy/) });
      expect(readFileSync(join(lock, "pid"), "utf8")).toBe(String(holder));
      expect(sandbox.edits()).toHaveLength(0);
    });

    it("should wait the default time for a busy lock when the wait override is below its minimum", () => {
      const sandbox = ensured();
      const lock = sandbox.lockDir();
      writeFileSync(join(lock, "pid"), String(liveHolder()));
      // the holder lets go after 2 s, well inside the 20 s default and well past an override taken as 0
      const release = spawn("/bin/sh", ["-c", `sleep 2; rm -rf '${lock}'`], { stdio: "ignore" });
      onTestFinished(() => {
        release.kill();
      });

      const run = sandbox.run("ensure", { QMD_INDEX_LOCK_WAIT_MS: "-1" });

      expect(run.out.status).toBe("ready");
    });

    it("should take over a lock a live pid has not refreshed for longer than the longest step", () => {
      const sandbox = ensured();
      const lock = sandbox.lockDir();
      writeFileSync(join(lock, "pid"), String(liveHolder()));
      age(lock, 2 * 60 * 60);

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("ready");
      expect(existsSync(lock)).toBe(false);
    });

    it("should let two concurrent ensure runs enter the body one after the other", async () => {
      const sandbox = fresh();
      sandbox.env.QMD_INDEX_LOCK_WAIT_MS = "10000";

      const runs = await Promise.all([sandbox.runAsync("ensure"), sandbox.runAsync("ensure")]);

      expect(runs.map((r) => r.out.status)).toEqual(["ready", "ready"]);
      const marks = sandbox.calls().map((c) => c.args[0]).filter((a) => a.startsWith("update-"));
      expect(marks).toEqual(["update-start", "update-end", "update-start", "update-end"]);
    });

    it("should leave a lock alone at release when another run took it over", () => {
      const sandbox = ensured();
      const lock = join(sandbox.trees, `${PREFIX}.lock`);

      const run = sandbox.run("ensure", { FAKE_STEAL_LOCK: lock });

      expect(run.out.status).toBe("ready");
      expect(readFileSync(join(lock, "pid"), "utf8")).toBe("1");
    });

    it("should clear a lock whose holder died before writing its pid", () => {
      const sandbox = ensured();
      const lock = sandbox.lockDir();
      age(lock, 60);

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("ready");
      expect(existsSync(lock)).toBe(false);
      expect(readdirSync(sandbox.trees).filter((entry) => entry.includes(".lock.stale-"))).toEqual([]);
    });

    it("should clear a lock whose recorded holder is dead", () => {
      const sandbox = ensured();
      const lock = sandbox.lockDir();
      writeFileSync(join(lock, "pid"), String(deadPid()));

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("ready");
      expect(existsSync(lock)).toBe(false);
    });

    it("should take the same lock for embed and recover one left by a dead holder", () => {
      const sandbox = ensured();
      const lock = sandbox.lockDir();
      writeFileSync(join(lock, "pid"), String(deadPid()));

      const run = sandbox.run("embed");

      expect(run.out.status).toBe("ready");
      expect(existsSync(lock)).toBe(false);
    });
  });
});

// the race windows of the lock and the embed launcher, steered in process at the exact system call
describe("qmd-index in process", () => {
  const enoent = (path: unknown): Error => Object.assign(new Error(`ENOENT: ${String(path)}`), { code: "ENOENT" });

  function trees(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "qmd-index-lock-")));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  function staleLock(dir: string): string {
    const lock = join(dir, `${PREFIX}.lock`);
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), String(deadPid()));
    return lock;
  }

  const strays = (dir: string): string[] => readdirSync(dir).filter((entry) => entry.includes(".stale-"));

  describe("fn:withLock", () => {
    it("should enter once a busy lock vanishes before it is judged", () => {
      vi.stubEnv("QMD_INDEX_LOCK_WAIT_MS", "5000");
      const dir = trees();
      const lock = join(dir, `${PREFIX}.lock`);
      mkdirSync(lock);
      vi.mocked(statSync).mockImplementationOnce((path) => {
        fs.rmSync(lock, { recursive: true });
        throw enoent(path);
      });

      expect(withLock(dir, PREFIX, () => "ran")).toBe("ran");
      expect(existsSync(lock)).toBe(false);
    });

    it("should enter once another run moved the stale lock away first", () => {
      vi.stubEnv("QMD_INDEX_LOCK_WAIT_MS", "5000");
      const dir = trees();
      const lock = staleLock(dir);
      vi.mocked(renameSync).mockImplementationOnce((from) => {
        fs.rmSync(lock, { recursive: true });
        throw enoent(from);
      });

      expect(withLock(dir, PREFIX, () => "ran")).toBe("ran");
      expect(existsSync(lock)).toBe(false);
    });

    it("should enter once the stale lock it moved away is cleared before it is checked", () => {
      vi.stubEnv("QMD_INDEX_LOCK_WAIT_MS", "5000");
      const dir = trees();
      const lock = staleLock(dir);
      vi.mocked(statSync).mockImplementation(((path: string, options?: object) => {
        if (!String(path).includes(".stale-")) return fs.statSync(path, options);
        fs.rmSync(path, { recursive: true });
        throw enoent(path);
      }) as typeof statSync);

      expect(withLock(dir, PREFIX, () => "ran")).toBe("ran");
      expect(existsSync(lock)).toBe(false);
      expect(strays(dir)).toEqual([]);
    });

    it.each<[string, { ino?: number; mtimeMs?: number }]>([
      ["inode", { ino: 1 }],
      ["mtime", { mtimeMs: 1 }],
    ])("should put the lock back and report the index busy when the moved lock's %s differs from the one judged stale", (_field, shift) => {
      vi.stubEnv("QMD_INDEX_LOCK_WAIT_MS", "0");
      const dir = trees();
      const lock = staleLock(dir);
      const holder = readFileSync(join(lock, "pid"), "utf8");
      vi.mocked(statSync).mockImplementation(((path: string, options?: object) => {
        const info = fs.statSync(path, options) as import("node:fs").Stats;
        if (!String(path).includes(".stale-")) return info;
        return { ...info, ino: info.ino + (shift.ino ?? 0), mtimeMs: info.mtimeMs + (shift.mtimeMs ?? 0) };
      }) as typeof statSync);

      expect(() => withLock(dir, PREFIX, () => "ran")).toThrow(/^index busy/);
      expect(readFileSync(join(lock, "pid"), "utf8")).toBe(holder);
      expect(strays(dir)).toEqual([]);
    });

    it("should leave the moved lock for cleanup and report the index busy when another run takes the lock before it is put back", () => {
      vi.stubEnv("QMD_INDEX_LOCK_WAIT_MS", "0");
      const dir = trees();
      const lock = staleLock(dir);
      vi.mocked(statSync).mockImplementation(((path: string, options?: object) => {
        const info = fs.statSync(path, options) as import("node:fs").Stats;
        return String(path).includes(".stale-") ? { ...info, ino: info.ino + 1 } : info;
      }) as typeof statSync);
      vi.mocked(renameSync).mockImplementation((from, to) => {
        if (!String(from).includes(".stale-")) return fs.renameSync(from, to);
        fs.mkdirSync(lock);
        fs.writeFileSync(join(lock, "pid"), String(process.pid));
        throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
      });

      expect(() => withLock(dir, PREFIX, () => "ran")).toThrow(/^index busy/);
      expect(readFileSync(join(lock, "pid"), "utf8")).toBe(String(process.pid));
      expect(strays(dir)).toHaveLength(1);
    });

    it("should keep running when its lock is taken away mid-run, and leave the new holder's lock alone", () => {
      const dir = trees();
      const lock = join(dir, `${PREFIX}.lock`);

      const result = withLock(dir, PREFIX, () => {
        fs.rmSync(lock, { recursive: true });
        heartbeat?.();
        fs.mkdirSync(lock);
        fs.writeFileSync(join(lock, "pid"), "424242");
        return "ran";
      });

      expect(result).toBe("ran");
      expect(readFileSync(join(lock, "pid"), "utf8")).toBe("424242");
    });
  });

  describe("fn:startEmbed", () => {
    it("should record the job's pid and survive a launch error reported after the start", () => {
      const cache = trees();
      vi.stubEnv("XDG_CACHE_HOME", cache);
      const child = Object.assign(new EventEmitter(), { pid: 4242, unref: vi.fn() });
      vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);

      startEmbed(PREFIX, [`${PREFIX}-docs`]);

      expect(() => child.emit("error", new Error("spawn /bin/sh EAGAIN"))).not.toThrow();
      expect(readFileSync(join(cache, "qmd/trees", `${PREFIX}.embed.pid`), "utf8")).toBe("4242");
      expect(child.unref).toHaveBeenCalledOnce();
    });
  });
});
