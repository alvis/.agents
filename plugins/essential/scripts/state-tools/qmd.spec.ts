import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { defaultQmdRunner } from "./qmd.ts";

/** what qmd 2.9.0 printed for `qmd --index t search heartbeat -c demo-streams --json` on a temporary index, which the runner must read */
const REAL_QMD_JSON = `[
  {
    "docid": "#15c83f",
    "score": 0,
    "file": "qmd://demo-streams/demo/state.mdcx?index=t",
    "line": 12,
    "title": "state",
    "snippet": "@@ -11,3 @@ (10 before, 0 after)\\n:: state:task {status: planned, summary: Other thing} #task-B\\n  Mentions the heartbeat interval here.\\n"
  }
]`;

/** a directory of fake executables, removed after the test */
function workshop(): { dir: string; script: (name: string, body: string) => string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "qmd-fake-")));

  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

  return {
    dir,
    script: (name, body) => {
      const path = join(dir, name);

      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);

      return path;
    },
  };
}

/** what `qmd-index ensure` prints for a ready repository */
function ensured(dir: string, mode = "hybrid"): string {
  const collections = ["streams", "history", "memory", "docs"].map((suffix) => ({
    name: `demo-${suffix}`,
    root: suffix === "streams" ? join(dir, "state", "works") : join(dir, "state"),
  }));

  return JSON.stringify({ status: "ready", mode, collections });
}

/** writes a JSON file a fake script prints, so quoting never matters */
function printing(dir: string, name: string, text: string): string {
  const path = join(dir, name);

  writeFileSync(path, text);

  return `cat ${path}`;
}

describe("fn:defaultQmdRunner", () => {
  it("should read real qmd output and map a hit to the file it indexes", () => {
    const { dir, script } = workshop();
    const args = join(dir, "args.txt");
    const runner = defaultQmdRunner({
      cwd: dir,
      qmdIndex: script("qmd-index", printing(dir, "ensure.json", ensured(dir))),
      qmd: script("qmd", `printf '%s\\n' "$@" > ${args}\n${printing(dir, "hits.json", REAL_QMD_JSON)}`),
    });

    expect(runner({ terms: ["heartbeat", "lease timing"], limit: 6 })).toEqual({
      status: "ok",
      hits: [{ file: join(dir, "state", "works", "demo", "state.mdcx"), line: 12 }],
    });

    const asked = readFileSync(args, "utf8").split("\n");

    expect(asked).toEqual(
      expect.arrayContaining(["query", "--no-rerank", "demo-streams", "demo-history", "demo-memory", "-n", "6", "--json"]),
    );
    expect(asked).not.toContain("demo-docs");
    expect(asked.join("\n")).toContain('lex: "heartbeat" "lease timing"\nvec: heartbeat lease timing');
  });

  it("should read a quote inside a term as a space, so the lex query stays well formed (F9)", () => {
    const { dir, script } = workshop();
    const args = join(dir, "args.txt");
    const runner = defaultQmdRunner({
      cwd: dir,
      qmdIndex: script("qmd-index", printing(dir, "ensure.json", ensured(dir))),
      qmd: script("qmd", `printf '%s\\n' "$@" > ${args}\n${printing(dir, "hits.json", REAL_QMD_JSON)}`),
    });

    runner({ terms: ['say "hello" now'], limit: 2 });

    expect(readFileSync(args, "utf8")).toContain('lex: "say  hello  now"\nvec: say "hello" now');
  });

  it("should search lexically while no vectors exist", () => {
    const { dir, script } = workshop();
    const args = join(dir, "args.txt");
    const runner = defaultQmdRunner({
      qmdIndex: script("qmd-index", printing(dir, "ensure.json", ensured(dir, "lexical"))),
      qmd: script("qmd", `printf '%s\\n' "$@" > ${args}\n${printing(dir, "hits.json", "[]")}`),
    });

    expect(runner({ terms: ["a", "b"], limit: 3 })).toEqual({ status: "ok", hits: [] });
    expect(readFileSync(args, "utf8").split("\n")).toEqual(expect.arrayContaining(["search", "a b"]));
  });

  it("should drop a hit outside the state collections, an unreadable address, and keep a hit without a line", () => {
    const { dir, script } = workshop();
    const hits = JSON.stringify([
      { file: "qmd://demo-docs/docs/a.md", line: 1 },
      { file: "not an address", line: 2 },
      { file: "qmd://demo-memory/overview.mdcx" },
    ]);
    const runner = defaultQmdRunner({
      qmdIndex: script("qmd-index", printing(dir, "ensure.json", ensured(dir))),
      qmd: script("qmd", printing(dir, "hits.json", hits)),
    });

    expect(runner({ terms: ["x"], limit: 1 })).toEqual({
      status: "ok",
      hits: [{ file: join(dir, "state", "overview.mdcx") }],
    });
  });

  it("should read a sentence for no results as no hits", () => {
    const { dir, script } = workshop();
    const runner = defaultQmdRunner({
      qmdIndex: script("qmd-index", printing(dir, "ensure.json", ensured(dir))),
      qmd: script("qmd", "echo 'No results found.'"),
    });

    expect(runner({ terms: ["x"], limit: 1 })).toEqual({ status: "ok", hits: [] });
  });

  it.each([
    ["ensure reports unavailable", (d: string) => JSON.stringify({ status: "unavailable", reason: "qmd is not installed", collections: [] }), "qmd is not installed"],
    ["ensure gives no reason", () => JSON.stringify({ status: "unavailable" }), "qmd-index is not ready"],
    ["no state collection exists", () => JSON.stringify({ status: "ready", mode: "hybrid", collections: [{ name: "demo-docs", root: "/x" }] }), "qmd has no state collections"],
    ["ensure lists no collections", () => JSON.stringify({ status: "ready", mode: "hybrid" }), "qmd has no state collections"],
    ["ensure prints no JSON", () => "not json", "printed no JSON"],
  ])("should answer unavailable in words when %s", (_name, report, reason) => {
    const { dir, script } = workshop();
    const runner = defaultQmdRunner({
      qmdIndex: script("qmd-index", printing(dir, "ensure.json", report(dir))),
      qmd: script("qmd", "exit 9"),
    });
    const outcome = runner({ terms: ["x"], limit: 1 });

    expect(outcome.status).toBe("unavailable");
    expect(outcome).toMatchObject({ reason: expect.stringContaining(reason) });
  });

  it("should answer unavailable when a command fails, is missing, or prints something else", () => {
    const { dir, script } = workshop();
    const ready = script("qmd-index", printing(dir, "ensure.json", ensured(dir)));

    expect(defaultQmdRunner({ qmdIndex: script("bad-index", "echo boom >&2; exit 3"), qmd: "unused" })({ terms: ["x"], limit: 1 })).toEqual({
      status: "unavailable",
      reason: expect.stringContaining("exited 3: boom"),
    });
    expect(defaultQmdRunner({ qmdIndex: ready, qmd: join(dir, "missing-qmd") })({ terms: ["x"], limit: 1 })).toEqual({
      status: "unavailable",
      reason: expect.stringContaining("could not run"),
    });
    expect(defaultQmdRunner({ qmdIndex: ready, qmd: script("qmd", "echo gibberish") })({ terms: ["x"], limit: 1 })).toEqual({
      status: "unavailable",
      reason: expect.stringContaining("printed no JSON"),
    });
  });

  it("should by default run the qmd-index beside these scripts and the qmd on PATH", () => {
    const { dir, script } = workshop();
    const indexed = join(dir, "indexed.txt");
    // qmd-index starts through `env bash`, so this stands in for its interpreter and the real script never runs
    script("bash", `printf '%s\\n' "$@" > ${indexed}\n${printing(dir, "ensure.json", ensured(dir))}`);
    script("qmd", printing(dir, "hits.json", REAL_QMD_JSON));
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);

    const outcome = defaultQmdRunner()({ terms: ["heartbeat"], limit: 1 });

    expect(outcome).toEqual({ status: "ok", hits: [{ file: join(dir, "state", "works", "demo", "state.mdcx"), line: 12 }] });
    expect(readFileSync(indexed, "utf8")).toMatch(/\/scripts\/qmd-index\nensure\n$/);
  });
});
