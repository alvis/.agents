import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const here = import.meta.dirname;
const contextScript = resolve(here, "context.sh");
const sessionStart = resolve(here, "session-start");
const subagentStart = resolve(here, "subagent-start");
const roots: string[] = [];
// Work state lives under HOME, outside the repository, so every run gets its own.
let home = "";
let state = "";
beforeEach(() => {
  home = temporary();
  state = resolve(home, ".agents/states/github.com/test/repo");
});
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function temporary(): string {
  const root = mkdtempSync(resolve(tmpdir(), "context-hook-"));
  roots.push(root);
  return root;
}
function fixture(): string {
  const root = temporary();
  const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
  expect(init.status, init.stderr).toBe(0);
  const branch = spawnSync(
    "git",
    ["-C", root, "symbolic-ref", "HEAD", "refs/heads/main"],
    { encoding: "utf8" },
  );
  expect(branch.status, branch.stderr).toBe(0);
  const remote = spawnSync(
    "git",
    ["-C", root, "remote", "add", "origin", "git@github.com:Test/Repo.git"],
    { encoding: "utf8" },
  );
  expect(remote.status, remote.stderr).toBe(0);
  for (const relative of [
    "README.md",
    "CONTEXT.md",
    "DESIGN.md",
    "PLAN.md",
    "NOTES.md",
    "@state/works/eng-42/goal.mdcx",
    "@state/works/eng-42/state/working.mdcx",
    "@state/works/eng-42/state.mdcx",
    "@state/works/eng-42/decisions.mdcx",
    "@state/works/eng-99/state/working.mdcx",
    "@state/works/eng-99/state.mdcx",
    "docs/README.md",
    "docs/architecture/README.md",
    "docs/architecture/runtime-boundaries.md",
    "docs/architecture/LEGACY.md",
    "docs/architecture/decisions/runtime/0001-runtime.md",
    "docs/design/README.md",
    "docs/design/system.md",
    "docs/design/checkout-flow.md",
    "docs/design/LEGACY.md",
    "docs/design/system/10-tokens.md",
    "@state/works/eng-99/goal.mdcx",
  ]) {
    const path = relative.startsWith("@state/")
      ? resolve(state, relative.slice("@state/".length))
      : resolve(root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  try {
    linkSync(resolve(root, "README.md"), resolve(root, "readme.md"));
  } catch {
    /* case-insensitive filesystem */
  }
  return root;
}
function hook(root: string, executable: string, input = ""): string {
  const environment = { ...process.env, HOME: home };
  delete environment.STATE_WORK_ID;
  const result = spawnSync(executable, [], {
    cwd: root,
    encoding: "utf8",
    input,
    env: environment,
  });
  expect(result.status, result.stderr).toBe(0);
  const payload = JSON.parse(result.stdout) as {
    hookSpecificOutput: { additionalContext: string };
  };
  return payload.hookSpecificOutput.additionalContext;
}
function repoContext(root: string, workId?: string): string {
  const environment = { ...process.env, HOME: home };
  if (workId === undefined) delete environment.STATE_WORK_ID;
  else environment.STATE_WORK_ID = workId;
  const result = spawnSync(
    "/bin/bash",
    [
      "-c",
      `source "$CONTEXT_SCRIPT"; get_repo_root_documents_context "$CONTEXT_ROOT"`,
    ],
    {
      encoding: "utf8",
      env: {
        ...environment,
        CONTEXT_SCRIPT: contextScript,
        CONTEXT_ROOT: root,
      },
    },
  );
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}
function assertOrdered(context: string, paths: readonly string[]): void {
  for (const path of paths) expect(context).toContain(path);
  for (let index = 1; index < paths.length; index += 1)
    expect(context.indexOf(paths[index - 1]!)).toBeLessThan(
      context.indexOf(paths[index]!),
    );
}

describe("Essential context discovery", () => {
  it("selects only canonical root documents and active work entrypoints", () => {
    const root = fixture();
    const output = repoContext(root, "eng-42");
    expect(output).not.toContain("\\n");
    assertOrdered(output, [
      "README.md",
      `${state}/works/eng-42/goal.mdcx`,
      `${state}/works/eng-42/state/working.mdcx`,
      `${state}/works/eng-42/state.mdcx`,
      "docs/README.md",
      "docs/architecture/README.md",
      "docs/design/README.md",
    ]);
    for (const absent of [
      `${state}/works/eng-99/state/working.mdcx`,
      `${state}/works/eng-99/state.mdcx`,
      `${state}/works/eng-99/goal.mdcx`,
      "CONTEXT.md",
      "DESIGN.md",
      "PLAN.md",
      "NOTES.md",
      `${state}/works/eng-42/decisions.mdcx`,
      "docs/architecture/LEGACY.md",
      "docs/architecture/runtime-boundaries.md",
      "docs/architecture/decisions/runtime/0001-runtime.md",
      "docs/design/LEGACY.md",
      "docs/design/system.md",
      "docs/design/checkout-flow.md",
      "docs/design/system/10-tokens.md",
    ])
      expect(output, absent).not.toContain(absent);
    expect(output.match(/^- readme\.md$/gim)).toHaveLength(1);
  });

  it("points at state outside the repository by its absolute path", () => {
    const root = fixture();
    const output = repoContext(root, "eng-42");
    expect(state.startsWith(root)).toBe(false);
    expect(output).toContain(`- ${state}/works/eng-42/goal.mdcx\n`);
    expect(output).not.toContain(".state/");
  });

  it("says state is unresolved when the repository has no network remote", () => {
    const root = fixture();
    spawnSync("git", ["-C", root, "remote", "remove", "origin"]);
    const output = repoContext(root, "eng-42");
    expect(output).toContain("State location is unresolved");
    expect(output).not.toContain("/works/eng-42");
  });

  it("lists a legacy stream as handled by hand instead of pointing at it", () => {
    const root = fixture();
    rmSync(resolve(state, "works/eng-42/state.mdcx"));
    writeFileSync(resolve(state, "works/eng-42/state.md"), "");
    const output = repoContext(root, "eng-42");
    expect(output).toContain("handled by hand under the state-write lease");
    expect(output).toContain(`  - ${state}/works/eng-42/state.md\n`);
    expect(output).not.toMatch(/^- .*\/works\/eng-42\//m);
  });

  it("omits every work detail when active selection is ambiguous", () => {
    const output = repoContext(fixture());
    expect(output).not.toMatch(/\/works\/(?:eng-42|eng-99)\/state/);
    expect(output).not.toMatch(/\/works\/(?:eng-42|eng-99)\/goal\.mdcx/);
    assertOrdered(output, [
      "README.md",
      "docs/README.md",
      "docs/architecture/README.md",
      "docs/design/README.md",
    ]);
  });

  it("session start injects ordered state entrypoints while subagent start omits catalogs", () => {
    const root = fixture();
    rmSync(resolve(state, "works/eng-99"), { recursive: true });
    const session = hook(root, sessionStart, '{"source":"startup"}\n');
    expect(session).not.toContain("\\n");
    expect(session).not.toContain("CONTEXT.md");
    assertOrdered(session, [
      `${state}/works/eng-42/goal.mdcx`,
      `${state}/works/eng-42/state/working.mdcx`,
      `${state}/works/eng-42/state.mdcx`,
      "docs/README.md",
      "docs/architecture/README.md",
      "docs/design/README.md",
    ]);
    const subagent = hook(root, subagentStart);
    expect(subagent).toContain("**Working directory**");
    expect(subagent).toContain("Standards:");
    expect(subagent).not.toContain("## Target Repo Documents");
    for (const path of [
      "README.md",
      `${state}/works/eng-42/goal.mdcx`,
      `${state}/works/eng-42/state/working.mdcx`,
      `${state}/works/eng-42/state.mdcx`,
      "docs/README.md",
    ])
      expect(subagent).not.toContain(path);
  });

  it("discovers a pure jj root from a nested directory", () => {
    const base = temporary();
    const root = resolve(base, "pure jj");
    const nested = resolve(root, "nested/project");
    const binaries = resolve(base, "bin");
    mkdirSync(nested, { recursive: true });
    mkdirSync(binaries);
    const jj = resolve(binaries, "jj");
    writeFileSync(
      jj,
      '#!/bin/sh\n[ "$1" = --ignore-working-copy ] && shift\n[ "$1" = root ] || exit 1\nprintf \'%s\\n\' "$JJ_ACTIVE_ROOT"\n',
    );
    chmodSync(jj, 0o755);
    const result = spawnSync(
      "/bin/bash",
      ["-c", 'source "$CONTEXT_SCRIPT"; get_repo_root'],
      {
        cwd: nested,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binaries}:${process.env.PATH}`,
          JJ_ACTIVE_ROOT: root,
          CONTEXT_SCRIPT: contextScript,
        },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(root);
  });
});
