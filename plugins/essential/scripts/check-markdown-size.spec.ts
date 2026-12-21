import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

const here = import.meta.dirname;
const checker = resolve(here, "check-markdown-size");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

class Harness {
  readonly root = mkdtempSync(resolve(tmpdir(), "markdown-size-"));
  readonly state = resolve(this.root, "state");
  readonly log = resolve(this.root, "wc.log");
  readonly environment: NodeJS.ProcessEnv;
  constructor() {
    roots.push(this.root);
    mkdirSync(this.state);
    const binaries = resolve(this.root, "bin");
    mkdirSync(binaries);
    const wc = resolve(binaries, "wc");
    writeFileSync(
      wc,
      '#!/bin/sh\nprintf \'call\\n\' >>"$WC_LOG"\nexec /usr/bin/wc "$@"\n',
    );
    chmodSync(wc, 0o755);
    this.environment = {
      ...process.env,
      PATH: `${binaries}:${process.env.PATH}`,
      WC_LOG: this.log,
    };
  }
  bytes(name: string, size: number): string {
    const path = resolve(this.root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc(size, "x"));
    return path;
  }
  run(...paths: readonly string[]) {
    const result = spawnSync(checker, ["--state-dir", this.state, ...paths], {
      encoding: "utf8",
      env: this.environment,
    });
    return {
      exitCode: result.status ?? 1,
      payload: JSON.parse(result.stdout) as Record<string, unknown>,
      stderr: result.stderr,
    };
  }
  calls(): number {
    try {
      return readFileSync(this.log, "utf8").trim().split("\n").filter(Boolean)
        .length;
    } catch {
      return 0;
    }
  }
}

describe("work markdown size budgeting", () => {
  it("should exempt the complete root journal and backlog indexes but not their entries", () => {
    const harness = new Harness();
    // One byte above the existing 16 KiB limit distinguishes exclusion from a passing measurement.
    const index = harness.bytes("state/journals.mdcx", 16_385);
    const summary = harness.bytes(
      "state/journals/essential/2026-09-30-demo.mdcx",
      16_385,
    );
    const local = harness.bytes("state/works/demo/artifacts/journals.md", 16_385);
    const backlogIndex = harness.bytes("state/backlogs.mdcx", 16_385);
    const backlogItem = harness.bytes(
      "state/backlogs/backlog-1-demo.mdcx",
      16_385,
    );

    const result = harness.run(
      index,
      summary,
      local,
      backlogIndex,
      backlogItem,
    );

    expect(result).toMatchObject({
      exitCode: 0,
      payload: {
        status: "warn",
        checked: 3,
        excluded: [index, backlogIndex],
        oversized: [
          { path: summary, bytes: 16_385 },
          { path: local, bytes: 16_385 },
          { path: backlogItem, bytes: 16_385 },
        ],
      },
    });
  });

  it("should skip a stream's task registry, live or archived, while the overview still warns", () => {
    const harness = new Harness();
    const registry = harness.bytes("state/works/demo/state.mdcx", 16_385);
    const archivedRegistry = harness.bytes("state/archive/done/state.mdcx", 16_385);
    const overview = harness.bytes("state/overview.mdcx", 16_385);
    // the same names one level off are ordinary documents
    const nested = harness.bytes("state/works/demo/state/state.mdcx", 16_385);
    const nestedOverview = harness.bytes("state/journals/overview.mdcx", 16_385);

    const result = harness.run(registry, archivedRegistry, overview, nested, nestedOverview);

    expect(result).toMatchObject({
      exitCode: 0,
      payload: {
        status: "warn",
        checked: 3,
        excluded: [registry, archivedRegistry],
        oversized: [
          { path: overview, bytes: 16_385 },
          { path: nested, bytes: 16_385 },
          { path: nestedOverview, bytes: 16_385 },
        ],
      },
    });
  });

  it("keeps the 16 KiB boundary in one measurement pass", () => {
    const harness = new Harness();
    const result = harness.run(
      harness.bytes("state/works/eng-421/fifteen kib.md", 15 * 1024),
      harness.bytes("state/works/eng-421/boundary.md", 16_384),
    );
    expect(result).toMatchObject({
      exitCode: 0,
      payload: { status: "pass", checked: 2, oversized: [] },
    });
    expect(harness.calls()).toBe(1);
  });

  it("returns every oversized file after one measurement", () => {
    const harness = new Harness();
    const first = harness.bytes("state/works/eng-421/one.md", 16_385);
    const second = harness.bytes(
      "state/works/eng-421/dir with spaces/two.md",
      20_000,
    );
    const result = harness.run(
      first,
      second,
      harness.bytes("state/works/eng-421/valid.md", 12_289),
    );
    expect(result.exitCode).toBe(0);
    expect(result.payload.status).toBe("warn");
    expect(result.payload.oversized).toEqual([
      { path: first, bytes: 16_385 },
      { path: second, bytes: 20_000 },
    ]);
    expect(harness.calls()).toBe(1);
  });

  it("deduplicates and excludes working and external Markdown", () => {
    const harness = new Harness();
    const measured = harness.bytes("state/works/eng-421/normal.md", 100);
    const excluded = [
      harness.bytes("state/works/eng-421/state/working.mdcx", 30_000),
      harness.bytes("docs/README.md", 30_000),
      harness.bytes("plugins/example/SKILL.md", 30_000),
    ];
    const result = harness.run(measured, measured, ...excluded);
    expect(result).toMatchObject({ exitCode: 0, payload: { checked: 1 } });
    expect((result.payload.excluded as string[]).sort()).toEqual(
      excluded.sort(),
    );
    expect(harness.calls()).toBe(1);
  });

  it("passes all-excluded input without calling wc", () => {
    const harness = new Harness();
    const result = harness.run(
      harness.bytes("state/works/eng-421/state/working.mdcx", 30_000),
      harness.bytes("docs/architecture/large.md", 30_000),
    );
    expect(result).toMatchObject({
      exitCode: 0,
      payload: { status: "pass", checked: 0 },
    });
    expect(harness.calls()).toBe(0);
  });

  it("excludes traversal, symlink, and another state root", () => {
    const harness = new Harness();
    const outside = harness.bytes("docs/outside.md", 20_000);
    const linked = harness.bytes("docs/linked-outside.md", 20_000);
    const traversal = `${harness.state}/../docs/outside.md`;
    const symlink = resolve(harness.state, "works/eng-421/linked.md");
    mkdirSync(dirname(symlink), { recursive: true });
    symlinkSync(linked, symlink);
    const other = harness.bytes("other/state/works/eng-9/other.md", 20_000);
    const result = harness.run(traversal, symlink, other);
    expect(result).toMatchObject({
      exitCode: 0,
      payload: { status: "pass", checked: 0 },
    });
    expect((result.payload.excluded as string[]).sort()).toEqual(
      [traversal, symlink, other].sort(),
    );
    expect(readFileSync(outside).length).toBe(20_000);
  });

  it("should distinguish invalid input from an oversize warning", () => {
    const harness = new Harness();
    const invalid = harness.bytes("state/works/eng-421/data.mdc", 10);
    for (const paths of [
      [],
      ["relative.md"],
      [resolve(harness.root, "missing.md")],
      [invalid],
    ]) {
      expect(harness.run(...paths)).toMatchObject({
        exitCode: 2,
        payload: { status: "invalid" },
      });
    }
    expect(harness.calls()).toBe(0);
    const missingState = spawnSync(
      checker,
      [resolve(harness.root, "missing.md")],
      { encoding: "utf8", env: harness.environment },
    );
    expect(missingState.status).toBe(2);
    expect(JSON.parse(missingState.stdout).status).toBe("invalid");
  });
});
