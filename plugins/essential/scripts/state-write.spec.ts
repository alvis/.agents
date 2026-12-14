import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, onTestFinished } from "vitest";

import { decodeDocument, encodeDocument, kindForPath } from "./state-codec.ts";
import { example, edit } from "./state-codec/test-support.ts";

import type { SpawnSyncReturns } from "node:child_process";

import type { DocumentInput } from "./state-codec.ts";

interface GlobalWriteHarness {
  root: string;
  state: string;
  work: string;
  token: string;
}

const here = import.meta.dirname;
const leaseScript = resolve(here, "state-lease");
const stateWrite = resolve(here, "state-write");
const roots: string[] = [];
/** the state-root lock every stream's actors check-and-replace holds */
const ACTORS_LOCK = ".actors.mdcx.lock";

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

class StateWriteHarness {
  readonly root: string;
  readonly workDirectory: string;
  readonly leasePath: string;
  constructor() {
    this.root = mkdtempSync(resolve(tmpdir(), "state-write-"));
    roots.push(this.root);
    this.workDirectory = resolve(this.root, "works/demo");
    this.leasePath = resolve(this.workDirectory, "lease.json");
    mkdirSync(resolve(this.workDirectory, "state"), { recursive: true });
  }
  acquire(...args: readonly string[]): string {
    const completed = spawnSync(
      "/bin/bash",
      [
        leaseScript,
        "acquire",
        "--work-dir",
        this.workDirectory,
        "--capability",
        "pm",
        "--session",
        "s1",
        ...args,
      ],
      { encoding: "utf8" },
    );
    expect(completed.status, completed.stderr).toBe(0);
    return String((JSON.parse(completed.stdout) as { token: string }).token);
  }
  write(
    token: string,
    target: string,
    content = "content\n",
    env: NodeJS.ProcessEnv = process.env,
    args: readonly string[] = [],
  ) {
    const completed = spawnSync(
      "/bin/bash",
      [
        stateWrite,
        "--work-dir",
        this.workDirectory,
        "--token",
        token,
        "--target",
        target,
        ...args,
      ],
      { encoding: "utf8", input: content, env },
    );
    return {
      exitCode: completed.status ?? 1,
      payload: (completed.stdout ? JSON.parse(completed.stdout) : {}) as Record<
        string,
        unknown
      >,
      stderr: completed.stderr,
    };
  }
  // Puts fake commands first on PATH; each maps a name to its bash body.
  withFakeCommands(commands: Record<string, string>): NodeJS.ProcessEnv {
    const bin = resolve(this.root, "bin");
    mkdirSync(bin, { recursive: true });
    for (const [name, body] of Object.entries(commands))
      writeFileSync(resolve(bin, name), `#!/bin/bash\n${body}`, {
        mode: 0o755,
      });
    return { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` };
  }
  expire(): void {
    const record = JSON.parse(readFileSync(this.leasePath, "utf8")) as Record<
      string,
      unknown
    >;
    record.expires_at_epoch = 0;
    writeFileSync(this.leasePath, JSON.stringify(record));
  }
}

describe("lease-guarded state writing", () => {
  // -h and --help share one option arm
  it(
    "should emit help only on stderr without stdin or state changes",
    async () => {
      const harness = new StateWriteHarness();
      const token = harness.acquire();
      writeFileSync(
        resolve(harness.workDirectory, "notes.txt"),
        "original state\n",
      );
      const statePath = resolve(harness.workDirectory, "notes.txt");
      const before = {
        entries: readdirSync(harness.root, { recursive: true }).sort(),
        lease: readFileSync(harness.leasePath),
        state: readFileSync(statePath),
      };
      const child = spawn(
        "/bin/bash",
        [
          stateWrite,
          "--work-dir",
          harness.workDirectory,
          "--token",
          token,
          "--target",
          "notes.txt",
          "--help",
        ],
        {
          cwd: harness.root,
          env: { ...process.env, TMPDIR: harness.root },
          stdio: "pipe",
          timeout: 2000,
          killSignal: "SIGKILL",
        },
      );
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.once("exit", () => child.stdin.destroy());
      const result = await new Promise((resolveResult, reject) => {
        child.once("error", reject);
        child.once("close", (status, signal) => {
          resolveResult({ status, signal });
        });
      });

      expect(result).toEqual({ status: 0, signal: null });
      expect(Buffer.concat(stdout).length).toBe(0);
      expect(Buffer.concat(stderr).length).toBeGreaterThan(0);
      expect({
        entries: readdirSync(harness.root, { recursive: true }).sort(),
        lease: readFileSync(harness.leasePath),
        state: readFileSync(statePath),
      }).toEqual(before);
    },
  );

  it("atomically writes content and heartbeats the lease", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    const before = JSON.parse(readFileSync(harness.leasePath, "utf8")) as {
      acquired_at: string;
      expires_at_epoch: number;
    };
    const result = harness.write(token, "notes.txt", "fresh state\n");
    expect(result).toMatchObject({
      exitCode: 0,
      payload: { status: "written" },
    });
    expect(
      readFileSync(resolve(harness.workDirectory, "notes.txt"), "utf8"),
    ).toBe("fresh state\n");
    const after = JSON.parse(readFileSync(harness.leasePath, "utf8")) as {
      acquired_at: string;
      expires_at_epoch: number;
    };
    expect(after.expires_at_epoch).toBeGreaterThanOrEqual(
      before.expires_at_epoch,
    );
    expect(after.acquired_at).toBe(before.acquired_at);
  });

  it("creates a nested target", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    const journal = example("journal");
    expect(harness.write(token, "state/journal.mdcx", journal).exitCode).toBe(
      0,
    );
    expect(
      readFileSync(
        resolve(harness.workDirectory, "state/journal.mdcx"),
        "utf8",
      ),
    ).toBe(journal);
  });

  describe("on a filesystem that refuses rename over an existing file", () => {
    // mimics macOS's WebDAV client: renaming to a new name works, over an existing file fails
    const refusingMv =
      'for target; do :; done\nif [ -e "$target" ]; then echo "mv: Invalid argument" >&2; exit 1; fi\nexec /bin/mv "$@"\n';
    const hiddenEntries = (directory: string) =>
      readdirSync(directory).filter((name) => name.startsWith("."));

    it("should fall back to copying and still heartbeat the lease", () => {
      const harness = new StateWriteHarness();
      const token = harness.acquire();
      const lease = JSON.parse(readFileSync(harness.leasePath, "utf8")) as {
        heartbeat_epoch: number;
      };
      writeFileSync(
        harness.leasePath,
        JSON.stringify({ ...lease, heartbeat_epoch: 0 }),
      );
      writeFileSync(resolve(harness.workDirectory, "notes.txt"), "old state\n");
      const env = harness.withFakeCommands({ mv: refusingMv });

      const result = harness.write(token, "notes.txt", "new state\n", env);

      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.payload).toMatchObject({ status: "written" });
      expect(
        readFileSync(resolve(harness.workDirectory, "notes.txt"), "utf8"),
      ).toBe("new state\n");
      const after = JSON.parse(readFileSync(harness.leasePath, "utf8")) as {
        heartbeat_epoch: number;
      };
      expect(after.heartbeat_epoch).toBeGreaterThan(0);
      expect(hiddenEntries(harness.workDirectory)).toEqual([]);
    });

    it("should not need cp, which also copies extended attributes a WebDAV volume refuses", () => {
      const harness = new StateWriteHarness();
      const token = harness.acquire();
      writeFileSync(resolve(harness.workDirectory, "notes.txt"), "old state\n");
      const env = harness.withFakeCommands({
        mv: refusingMv,
        cp: 'echo "cp: could not copy extended attributes: Operation not permitted" >&2\nexit 1\n',
      });

      const result = harness.write(token, "notes.txt", "new state\n", env);

      expect(result.exitCode, result.stderr).toBe(0);
      expect(
        readFileSync(resolve(harness.workDirectory, "notes.txt"), "utf8"),
      ).toBe("new state\n");
      expect(hiddenEntries(harness.workDirectory)).toEqual([]);
    });

    it("should restore the previous content when the fallback copy fails partway", () => {
      const harness = new StateWriteHarness();
      const token = harness.acquire();
      writeFileSync(resolve(harness.workDirectory, "notes.txt"), "old state\n");
      const env = harness.withFakeCommands({
        mv: refusingMv,
        // tears the target while writing the staged state-write content, as a dropped connection would
        cat: 'for source; do :; done\ncase "$(basename "$source")" in .state-write.*) printf "torn"; exit 1 ;; esac\nexec /bin/cat "$@"\n',
      });

      const result = harness.write(token, "notes.txt", "new state\n", env);

      expect(result.exitCode).not.toBe(0);
      expect(
        readFileSync(resolve(harness.workDirectory, "notes.txt"), "utf8"),
      ).toBe("old state\n");
      expect(hiddenEntries(harness.workDirectory)).toEqual([]);
    });
  });

  it("refuses free, expired, and foreign leases", () => {
    const free = new StateWriteHarness();
    expect(free.write("anything", "notes.txt")).toMatchObject({
      exitCode: 4,
      payload: { status: "lease_free" },
    });
    expect(existsSync(resolve(free.workDirectory, "notes.txt"))).toBe(false);

    const expired = new StateWriteHarness();
    const token = expired.acquire();
    expired.expire();
    expect(expired.write(token, "notes.txt")).toMatchObject({
      exitCode: 4,
      payload: { status: "lease_expired" },
    });

    const foreign = new StateWriteHarness();
    foreign.acquire();
    expect(foreign.write("deadbeef", "notes.txt")).toMatchObject({
      exitCode: 5,
      payload: { status: "lease_foreign" },
    });
  });

  // one target per refusal arm: traversal and absolute path
  it.each(["../escape.md", "/etc/escape.md"])(
    "refuses unsafe target %s",
    (target) => {
      const harness = new StateWriteHarness();
      const token = harness.acquire();
      expect(harness.write(token, target)).toMatchObject({
        exitCode: 2,
        payload: { status: "invalid" },
      });
    },
  );

  it("refuses a symlink target without touching its referent", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    const victim = resolve(harness.root, "victim.md");
    writeFileSync(victim, "original");
    symlinkSync(victim, resolve(harness.workDirectory, "notes.txt"));
    expect(harness.write(token, "notes.txt")).toMatchObject({
      exitCode: 2,
      payload: { status: "invalid" },
    });
    expect(readFileSync(victim, "utf8")).toBe("original");
  });

  it("leaves no temporary files on success or refusal", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    harness.write(token, "notes.txt");
    harness.write("wrong", "notes.txt");
    expect(
      readdirSync(harness.workDirectory).filter((name) =>
        name.startsWith(".state-write."),
      ),
    ).toEqual([]);
  });
});

describe("cmd:state-write typed state documents", () => {
  it("should write a document its location's kind accepts", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();

    const result = harness.write(token, "state.mdcx", example("stream"));

    expect(result).toMatchObject({
      exitCode: 0,
      payload: { status: "written" },
    });
    expect(
      readFileSync(resolve(harness.workDirectory, "state.mdcx"), "utf8"),
    ).toBe(example("stream"));
  });

  it("should write approvals.mdcx directly when every approver it links exists", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    writeFileSync(resolve(harness.root, "actors.mdcx"), example("actors"));

    const result = harness.write(token, "approvals.mdcx", example("approvals"));

    expect(result).toMatchObject({ exitCode: 0, payload: { status: "written" } });
  });

  it("should refuse a direct write of approvals.mdcx linking an approver that does not exist", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    writeFileSync(resolve(harness.root, "actors.mdcx"), example("actors"));

    const result = harness.write(
      token,
      "approvals.mdcx",
      edit("approvals", "approver: ../../actors.mdcx#owner, decidedAt", "approver: ../../actors.mdcx#nobody, decidedAt"),
    );

    expect(result).toMatchObject({
      exitCode: 2,
      payload: {
        status: "invalid",
        issues: [expect.objectContaining({ path: "works/demo/approvals.mdcx", ref: "approval-plan-1" })],
      },
    });
    expect(existsSync(resolve(harness.workDirectory, "approvals.mdcx"))).toBe(false);
  });

  it.each([
    [
      "content the kind rejects",
      "state.mdcx",
      edit("stream", "role: root", "role: leaf"),
    ],
    [
      "unparsable content",
      "state/unresolved.mdcx",
      edit("unresolved", "#q-2", "#q-1"),
    ],
    ["a location that binds no kind", "notes.mdcx", example("stream")],
  ])("should refuse %s without writing", (_, target, content) => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();

    const result = harness.write(token, target, content);

    expect(result).toEqual({
      exitCode: 2,
      payload: { status: "invalid", target, issues: [expect.any(Object)] },
      stderr: "",
    });
    expect(existsSync(resolve(harness.workDirectory, target))).toBe(false);
  });

  it("should refuse a legacy Markdown state document as legacy_stream", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();

    const result = harness.write(token, "state.md", "# Legacy\n");

    expect(result).toEqual({
      exitCode: 6,
      payload: {
        status: "legacy_stream",
        target: "state.md",
        issues: [
          expect.objectContaining({
            code: "legacy_stream",
            path: "works/demo/state.md",
          }),
        ],
      },
      stderr: "",
    });
    expect(existsSync(resolve(harness.workDirectory, "state.md"))).toBe(false);
  });

  it("should write Markdown outside the state document locations unchecked", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();

    expect(
      harness.write(token, "artifacts/report.md", "# Report\n").exitCode,
    ).toBe(0);
    expect(
      readFileSync(
        resolve(harness.workDirectory, "artifacts/report.md"),
        "utf8",
      ),
    ).toBe("# Report\n");
  });

  it("should refuse a legacy global target as legacy_stream", () => {
    const harness = globalHarness();

    const result = writeGlobal(harness, "overview.md");

    expect(result.status).toBe(6);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "legacy_stream",
    });
    expect(existsSync(resolve(harness.state, "overview.md"))).toBe(false);
  });
});

describe("cmd:state-write beside legacy root documents", () => {
  it.each(["overview", "actors"])("should write %s.mdcx and leave the legacy %s.md byte-identical", (name) => {
    const harness = globalHarness();
    writeFileSync(resolve(harness.state, `${name}.md`), "# Legacy\n");

    const result = writeGlobal(harness, `${name}.mdcx`);

    expect(result.status, result.stdout || result.stderr).toBe(0);
    expect(existsSync(resolve(harness.state, `${name}.mdcx`))).toBe(true);
    expect(readFileSync(resolve(harness.state, `${name}.md`), "utf8")).toBe("# Legacy\n");
  });
});

describe("cmd:state-write expected previous bytes", () => {
  const sha256 = (path: string): string =>
    createHash("sha256").update(readFileSync(path)).digest("hex");

  it("should write a global target that still holds the bytes the writer read", () => {
    const harness = globalHarness();
    const path = resolve(harness.state, "journals.mdcx");
    expect(writeGlobal(harness, "journals.mdcx").status).toBe(0);
    writeFileSync(path, "stale\n");

    const result = writeGlobal(harness, "journals.mdcx", "--expect-sha256", sha256(path));

    expect(result.status, result.stdout || result.stderr).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(contentFor("journals.mdcx"));
  });

  it("should refuse a global target whose bytes changed since the writer read them, writing nothing", () => {
    const harness = globalHarness();
    const path = resolve(harness.state, "journals.mdcx");
    expect(writeGlobal(harness, "journals.mdcx").status).toBe(0);
    const read = sha256(path);
    writeFileSync(path, "another stream's write\n");

    const result = writeGlobal(harness, "journals.mdcx", "--expect-sha256", read);

    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "stale", target: "journals.mdcx", expected: read });
    expect(readFileSync(path, "utf8")).toBe("another stream's write\n");
  });

  it("should refuse creating a target the writer read as absent once it exists", () => {
    const harness = globalHarness();
    expect(writeGlobal(harness, "backlogs.mdcx").status).toBe(0);

    const result = writeGlobal(harness, "backlogs.mdcx", "--expect-sha256", "none");

    expect(result.status).toBe(3);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "stale", expected: "none" });
  });

  it("should create a target the writer read as absent", () => {
    const harness = globalHarness();

    const result = writeGlobal(harness, "backlogs.mdcx", "--expect-sha256", "none");

    expect(result.status, result.stdout || result.stderr).toBe(0);
  });

  it("should verify a stream target the same way", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    const path = resolve(harness.workDirectory, "notes.txt");
    harness.write(token, "notes.txt", "first\n");
    const read = sha256(path);
    writeFileSync(path, "second\n");

    expect(harness.write(token, "notes.txt", "third\n", process.env, ["--expect-sha256", read])).toMatchObject({
      exitCode: 3,
      payload: { status: "stale" },
    });
    expect(harness.write(token, "notes.txt", "third\n", process.env, ["--expect-sha256", sha256(path)])).toMatchObject({
      exitCode: 0,
      payload: { status: "written" },
    });
  });

  it("should refuse an expected digest that is not a SHA-256", () => {
    const harness = globalHarness();

    const result = writeGlobal(harness, "journals.mdcx", "--expect-sha256", "abc");

    expect(result.status).toBe(2);
  });
});

describe("cmd:state-write global targets", () => {
  it.each([
    "overview.mdcx",
    "journals.mdcx",
    "journals/essential/2026-09-30-demo.mdcx",
    "backlogs.mdcx",
    "backlogs/backlog-12-doctor-fix-text.mdcx",
    "actors.mdcx",
  ])("should write allowlisted %s under the canonical state root", (target) => {
    const harness = globalHarness();
    const result = writeGlobal(harness, target);
    expect(result.status, result.stdout || result.stderr).toBe(0);
    expect(readFileSync(resolve(harness.state, target), "utf8")).toBe(
      contentFor(target),
    );
    expect(existsSync(resolve(harness.work, target))).toBe(false);
  });

  it.each([
    "../escape.md",
    "/tmp/escape.md",
    "journals/../overview.mdcx",
    "journals/web/2026-09-30-foreign.mdcx",
    "journals/web/2026-02-30-demo.mdcx",
    "journals/Web/2026-09-30-demo.mdcx",
    "works/foreign/state.mdcx",
    "environment.mdcx",
    "journals/web/nested/2026-09-30-demo.mdcx",
    "backlogs/backlog-0-zero.mdcx",
    "backlogs/backlog-07-padded.mdcx",
    "backlogs/backlog-3.mdcx",
    "backlogs/backlog-3-Upper.mdcx",
    "backlogs/nested/backlog-3-demo.mdcx",
    "backlogs/../overview.mdcx",
  ])("should refuse unsafe or unowned global target %s", (target) => {
    const harness = globalHarness();
    const before = readdirSync(harness.state, { recursive: true }).sort();
    expect(writeGlobal(harness, target).status).not.toBe(0);
    expect(readdirSync(harness.state, { recursive: true }).sort()).toEqual(
      before,
    );
  });

  it("should refuse removing actors.mdcx, which approvals link", () => {
    const harness = globalHarness();
    expect(writeGlobal(harness, "actors.mdcx").status).toBe(0);

    expect(writeGlobal(harness, "actors.mdcx", "--remove").status).not.toBe(0);
    expect(existsSync(resolve(harness.state, "actors.mdcx"))).toBe(true);
  });

  it("should refuse an actors document that drops an actor approvals may link", () => {
    const harness = globalHarness();
    expect(writeGlobal(harness, "actors.mdcx").status).toBe(0);

    const result = writeActors(harness, ({ attributes, blocks }) => ({
      attributes,
      blocks: blocks.filter((block) => !("ref" in block) || block.ref !== "owner"),
    }));

    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "invalid", issues: [{ ref: "owner" }] });
    expect(readFileSync(resolve(harness.state, "actors.mdcx"), "utf8")).toBe(example("actors"));
    expect(existsSync(resolve(harness.state, ACTORS_LOCK))).toBe(false);
  });

  it("should hold an actors write until another stream's actors write releases the state root's lock", () => {
    const harness = globalHarness();
    const lock = resolve(harness.state, ACTORS_LOCK);
    mkdirSync(lock);
    const started = Date.now();

    // another stream holds the lock for 1.5s, longer than an unblocked write takes, then releases it
    const result = spawnSync(
      "/bin/bash",
      ["-c", '(sleep 1.5; rmdir "$1") </dev/null >/dev/null 2>&1 & exec /bin/bash "$2" --work-dir "$3" --token "$4" --state-target actors.mdcx', "hold", lock, stateWrite, harness.work, harness.token],
      { encoding: "utf8", input: example("actors") },
    );

    expect(result.status, result.stdout).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_500);
    expect(existsSync(lock)).toBe(false);
  });

  it("should refuse an actors write while the lock stays held, leaving the lock and actors.mdcx alone", { timeout: 15_000 }, () => {
    const harness = globalHarness();
    const lock = resolve(harness.state, ACTORS_LOCK);
    mkdirSync(lock);

    const result = writeGlobal(harness, "actors.mdcx");

    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "invalid", error: expect.stringContaining(ACTORS_LOCK) });
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(resolve(harness.state, "actors.mdcx"))).toBe(false);
  });

  it("should let an actors write change an actor and add another", () => {
    const harness = globalHarness();
    expect(writeGlobal(harness, "actors.mdcx").status).toBe(0);

    const result = writeActors(harness, ({ attributes, blocks }) => ({
      attributes,
      blocks: [
        ...blocks.map((block) =>
          "ref" in block && block.ref === "owner" && block.type === "actor" && block.attributes.party === "human"
            ? { ...block, attributes: { ...block.attributes, name: "Maintainer" } }
            : block,
        ),
        { type: "actor", ref: "reviewer", attributes: { party: "human", name: "Second reviewer", authority: "Approves risk acceptance" } },
      ],
    }));

    expect(result.status, result.stdout).toBe(0);
  });

  it("should refuse a backlog number already held by another item", () => {
    const harness = globalHarness();
    expect(writeGlobal(harness, "backlogs/backlog-4-first.mdcx").status).toBe(
      0,
    );
    expect(writeGlobal(harness, "backlogs/backlog-4-first.mdcx").status).toBe(
      0,
    );
    expect(
      writeGlobal(harness, "backlogs/backlog-4-second.mdcx").status,
    ).not.toBe(0);
    expect(writeGlobal(harness, "backlogs/backlog-40-other.mdcx").status).toBe(
      0,
    );
    expect(
      existsSync(resolve(harness.state, "backlogs/backlog-4-second.mdcx")),
    ).toBe(false);
  });

  it("should refuse simultaneous work and state target arguments", () => {
    const harness = globalHarness();
    expect(
      writeGlobal(harness, "overview.mdcx", "--target", "state.mdcx").status,
    ).not.toBe(0);
    expect(existsSync(resolve(harness.state, "overview.mdcx"))).toBe(false);
    expect(existsSync(resolve(harness.work, "state.mdcx"))).toBe(false);
  });

  it.each(["target", "parent", "directory"])(
    "should refuse a symlink or nonregular global %s",
    (kind) => {
      const harness = globalHarness();
      const victim = resolve(harness.root, "victim");
      mkdirSync(victim);
      writeFileSync(resolve(victim, "overview.mdcx"), "untouched\n");
      if (kind === "target")
        symlinkSync(
          resolve(victim, "overview.mdcx"),
          resolve(harness.state, "overview.mdcx"),
        );
      if (kind === "parent")
        symlinkSync(victim, resolve(harness.state, "journals"));
      if (kind === "directory")
        mkdirSync(resolve(harness.state, "overview.mdcx"));
      expect(
        writeGlobal(
          harness,
          kind === "parent"
            ? "journals/web/2026-09-30-demo.mdcx"
            : "overview.mdcx",
        ).status,
      ).not.toBe(0);
      expect(readdirSync(victim)).toEqual(["overview.mdcx"]);
      expect(readFileSync(resolve(victim, "overview.mdcx"), "utf8")).toBe(
        "untouched\n",
      );
    },
  );

  it("should refuse a work directory outside a works folder", () => {
    const harness = new StateWriteHarness();
    const stray = resolve(harness.root, "stray/demo");
    mkdirSync(stray, { recursive: true });
    const acquired = spawnSync(
      "/bin/bash",
      [
        leaseScript,
        "acquire",
        "--work-dir",
        stray,
        "--capability",
        "pm",
        "--session",
        "stray",
      ],
      { encoding: "utf8" },
    );
    expect(acquired.status, acquired.stderr).toBe(0);
    const result = spawnSync(
      "/bin/bash",
      [
        stateWrite,
        "--work-dir",
        stray,
        "--token",
        (JSON.parse(acquired.stdout) as { token: string }).token,
        "--state-target",
        "overview.mdcx",
      ],
      { encoding: "utf8", input: "bad\n" },
    );
    expect(result.status).not.toBe(0);
    expect(existsSync(resolve(harness.root, "stray/overview.mdcx"))).toBe(
      false,
    );
  });
});

function globalHarness(): GlobalWriteHarness {
  const root = mkdtempSync(resolve(tmpdir(), "state-global-write-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const state = resolve(root, "states/github.com/test/repo");
  const work = resolve(state, "works/demo");
  mkdirSync(work, { recursive: true });
  const acquired = spawnSync(
    "/bin/bash",
    [
      leaseScript,
      "acquire",
      "--work-dir",
      work,
      "--capability",
      "pm",
      "--session",
      "global-test",
    ],
    { encoding: "utf8" },
  );
  expect(acquired.status, acquired.stderr).toBe(0);
  return {
    root,
    state,
    work,
    token: (JSON.parse(acquired.stdout) as { token: string }).token,
  };
}

function writeGlobal(
  harness: GlobalWriteHarness,
  target: string,
  ...args: string[]
): SpawnSyncReturns<string> {
  return spawnSync(
    "/bin/bash",
    [
      stateWrite,
      "--work-dir",
      harness.work,
      "--token",
      harness.token,
      "--state-target",
      target,
      ...args,
    ],
    { encoding: "utf8", input: contentFor(target) },
  );
}

/**
 * writes the actors example after one change, encoded through the codec
 * @param harness global write harness
 * @param change maps the decoded example to the document to write
 * @returns the state-write result
 */
function writeActors(
  harness: GlobalWriteHarness,
  change: (document: DocumentInput<"actors">) => DocumentInput<"actors">,
): SpawnSyncReturns<string> {
  const decoded = decodeDocument(example("actors"), "actors", "actors.mdcx");

  if (decoded.status !== "decoded") throw new Error("the actors example must decode");

  return spawnSync(
    "/bin/bash",
    [stateWrite, "--work-dir", harness.work, "--token", harness.token, "--state-target", "actors.mdcx"],
    { encoding: "utf8", input: encodeDocument("actors", change(decoded.document)) },
  );
}

/** the example of the kind a global target binds, else plain text */
function contentFor(target: string): string {
  const kind = kindForPath(target);

  return kind ? example(kind) : "global content\n";
}

describe("lease token delivery", () => {
  /** runs state-write without `--token`, the token in the environment only */
  function writeThroughEnvironment(harness: StateWriteHarness, token: string | undefined) {
    return spawnSync("/bin/bash", [stateWrite, "--work-dir", harness.workDirectory, "--target", "notes.txt"], {
      encoding: "utf8",
      input: "through the environment\n",
      env: { ...process.env, ...(token === undefined ? {} : { ESSENTIAL_LEASE_TOKEN: token }) },
    });
  }

  it("should write when the token arrives in ESSENTIAL_LEASE_TOKEN and never on the command line", () => {
    const harness = new StateWriteHarness();
    const token = harness.acquire();
    const completed = writeThroughEnvironment(harness, token);

    expect(completed.status, completed.stderr).toBe(0);
    expect(readFileSync(resolve(harness.workDirectory, "notes.txt"), "utf8")).toBe("through the environment\n");
  });

  it("should refuse a wrong environment token and a missing one", () => {
    const harness = new StateWriteHarness();

    harness.acquire();

    expect(writeThroughEnvironment(harness, "not-the-token").status).toBe(5);
    expect(writeThroughEnvironment(harness, undefined).status).toBe(2);
    const missing = writeThroughEnvironment(harness, undefined);

    expect(`${missing.stdout}${missing.stderr}`).toContain("ESSENTIAL_LEASE_TOKEN");
  });
});
