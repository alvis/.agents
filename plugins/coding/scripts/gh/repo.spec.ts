import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SUBCOMMANDS } from "./repo.ts";
import { cloud, runScript } from "./spec-harness.ts";

import type { RunOptions } from "./spec-harness.ts";

const scripts = join(import.meta.dirname, "..");
const repository = {
  full_name: "example/project",
  html_url: "https://github.com/example/project",
  default_branch: "main",
};

/** runs the `gh-repo-<argv[0]>.ts` drop-in with the remaining arguments against the fake gh */
function run(argv: readonly string[], options: RunOptions = {}) {
  const [subcommand, ...rest] = argv;
  return runScript(join(scripts, `gh-repo-${subcommand}.ts`), rest, options);
}

describe("cmd:gh-repo-<subcommand>", () => {
  it.each(Object.keys(SUBCOMMANDS))("should pass every argument of %s through to gh unchanged outside a cloud session", (subcommand) => {
    const argv = [subcommand, "example/project", "--json", "name"];
    const result = run(argv, { nativeExit: 2 });
    expect(result.calls).toEqual([{ args: ["repo", ...argv], stdin: "" }]);
    expect(result.status).toBe(2);
  });

  it("should project REST fields onto gh's --json names in a cloud session", () => {
    const result = run(
      ["view", "example/project", "--json", "nameWithOwner,defaultBranchRef"],
      { env: cloud, routes: { "repos/example/project": { body: repository } } },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      nameWithOwner: "example/project",
      defaultBranchRef: { name: "main" },
    });
  });

  it.each([
    [["view", "example/project"], "--json"],
    [["view", "example/project", "--json", "description"], "description"],
  ])("should refuse %j in a cloud session by naming %s", (argv, name) => {
    const result = run(argv, { env: cloud, routes: { "repos/example/project": { body: repository } } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(name);
  });

  it("should resolve --repo when no positional repository is given", () => {
    const result = run(["view", "--repo", "example/project", "--json", "url", "-q", ".url"], {
      env: cloud,
      routes: { "repos/example/project": { body: repository } },
    });
    expect(result.stdout).toBe(`${repository.html_url}\n`);
  });

  it("should clone through git over HTTPS, forwarding flags after --", () => {
    const result = run(["clone", "example/project", "work", "--", "--depth", "1"], { env: cloud, fakeGit: true });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      { args: ["git", "clone", "--depth", "1", "https://github.com/example/project.git", "work"], stdin: "" },
    ]);
  });
});
