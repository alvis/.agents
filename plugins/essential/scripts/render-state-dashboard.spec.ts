import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveDashboardTarget } from "./render-state-dashboard.ts";
import {
  APPLE_DOUBLE,
  createStateTree,
  edit,
  example,
  WORK,
} from "./state-codec/test-support.ts";

const work = `works/${WORK}`;
const cli = resolve(import.meta.dirname, "render-state-dashboard.ts");

/** runs the CLI on a path, writing any dashboard to the given output */
function run(path: string, output: string) {
  const completed = spawnSync(cli, [path, "--output", output], {
    encoding: "utf8",
  });

  return {
    exitCode: completed.status,
    stdout: completed.stdout ? (JSON.parse(completed.stdout) as unknown) : "",
    stderr: completed.stderr,
  };
}

describe("fn:resolveDashboardTarget", () => {
  it.each([
    ["a state root", "", ""],
    ["a work directory", work, work],
    ["an archived stream directory", `archive/${WORK}`, `archive/${WORK}`],
    [
      "a nested state document",
      `${work}/decisions/zod-only.mdcx`,
      `${work}/decisions/zod-only.mdcx`,
    ],
    [
      "a document of a stream named like a state-root folder",
      "works/journals/state/working.mdcx",
      "works/journals/state/working.mdcx",
    ],
  ])("should scope %s", (_, path, scope) => {
    const tree = createStateTree();

    mkdirSync(join(tree.root, `archive/${WORK}`), { recursive: true });
    tree.write("works/journals/state/working.mdcx", example("working"));

    expect(resolveDashboardTarget(join(tree.root, path))).toEqual({
      stateRoot: tree.root,
      scope,
    });
  });

  it("should recognize a state root holding only a legacy overview", () => {
    const tree = createStateTree();

    rmSync(join(tree.root, "overview.mdcx"));
    rmSync(join(tree.root, "works"), { recursive: true });
    tree.write("overview.md", "# Overview\n");

    expect(resolveDashboardTarget(tree.root)).toEqual({
      stateRoot: tree.root,
      scope: "",
    });
  });

  it.each([
    ["a missing path", "missing"],
    ["a directory that is no state root", `${work}/decisions`],
  ])("should name no target for %s", (_, path) => {
    const tree = createStateTree();

    expect(resolveDashboardTarget(join(tree.root, path))).toBeUndefined();
  });
});

describe("cmd:render-state-dashboard", () => {
  it("should write the dashboard and report where", () => {
    const tree = createStateTree();
    const output = join(tree.root, "dashboard.html");

    const result = run(join(tree.root, work), output);

    expect(result).toEqual({
      exitCode: 0,
      stdout: { status: "rendered", output },
      stderr: "",
    });
    expect(readFileSync(output, "utf8")).toMatch(/^<!doctype html>/);
  });

  it("should refuse a graph the invariants reject with its issues on stderr", () => {
    const tree = createStateTree();
    tree.write(
      `${work}/state.mdcx`,
      edit("stream", "currentTask: task-LFE", "currentTask: task-ZZZ"),
    );

    const result = run(tree.root, join(tree.root, "dashboard.html"));

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({
      status: "invalid",
      issues: [
        expect.objectContaining({
          code: "invariant_violation",
          path: `${work}/state.mdcx`,
        }),
      ],
    });
  });

  it("should check stream documents nothing links to", () => {
    // the root registry never links its review roll-up, so only enumerating the stream finds the drift
    const tree = createStateTree();
    tree.write(
      `${work}/reviews/correctness.mdcx`,
      `${example("review-area")}\n:: state:finding {severity: P2, status: open, summary: Another finding} #finding-another\n`,
    );

    const result = run(join(tree.root, work), join(tree.root, "dashboard.html"));

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({
      status: "invalid",
      issues: [
        expect.objectContaining({
          code: "invariant_violation",
          path: `${work}/review.mdcx`,
        }),
      ],
    });
  });

  it("should render the streams of a state root without an overview", () => {
    const tree = createStateTree();
    rmSync(join(tree.root, "overview.mdcx"));
    const output = join(tree.root, "dashboard.html");

    const result = run(tree.root, output);

    expect(result.exitCode).toBe(0);
    expect(readFileSync(output, "utf8")).toContain(
      `id="doc-works-${WORK}-state-mdcx"`,
    );
  });

  it("should render a state root and a stream beside AppleDouble sidecars of their files and folders", () => {
    const tree = createStateTree();
    for (const path of ["._overview.mdcx", "._overview.md", "._works", `works/._${WORK}`, `${work}/._state.mdcx`, `${work}/._state.md`, `${work}/._state`])
      tree.write(path, APPLE_DOUBLE);

    for (const target of [tree.root, join(tree.root, work)]) {
      const output = join(tree.root, "dashboard.html");

      expect(run(target, output)).toEqual({ exitCode: 0, stdout: { status: "rendered", output }, stderr: "" });
      expect(readFileSync(output, "utf8")).not.toContain("._");
    }
  });

  it("should list a legacy overview beside the migrated one and carry on", () => {
    const tree = createStateTree();
    const output = join(tree.root, "dashboard.html");
    tree.write("overview.md", "# Overview\n");

    const result = run(tree.root, output);
    const html = readFileSync(output, "utf8");

    expect(result.exitCode).toBe(0);
    expect(html).toContain("Legacy Markdown state");
    expect(html).toContain("overview.md");
  });

  it("should list a legacy stream with its path", () => {
    const tree = createStateTree();
    const output = join(tree.root, "dashboard.html");
    rmSync(join(tree.root, work, "state.mdcx"));
    tree.write(`${work}/state.md`, "# Legacy\n");

    const result = run(join(tree.root, work), output);

    expect(result.exitCode).toBe(0);
    expect(readFileSync(output, "utf8")).toContain(`${work}/state.md`);
  });

  it("should list a legacy file beside an MDCX stream root without refusing the stream", () => {
    const tree = createStateTree();
    const output = join(tree.root, "dashboard.html");
    tree.write(`${work}/goal.md`, "# Legacy goal\n");

    const result = run(join(tree.root, work), output);
    const html = readFileSync(output, "utf8");

    expect(result.exitCode).toBe(0);
    expect(html).toContain(`${work}/goal.md`);
    expect(html).toContain("Legacy files");
  });

  it("should exit 2 with usage for a path that names no state", () => {
    const tree = createStateTree();
    mkdirSync(join(tree.root, "elsewhere"));

    const result = run(join(tree.root, "elsewhere"), join(tree.root, "x.html"));

    expect(result).toEqual({
      exitCode: 2,
      stdout: "",
      stderr: expect.stringMatching(/^usage: /),
    });
  });
});
