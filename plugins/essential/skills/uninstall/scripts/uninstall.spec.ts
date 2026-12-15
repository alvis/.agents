import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  defaultAgentDestination,
  installManagedFiles,
  isHarnessName,
} from "../../../scripts/installation.ts";
import { main } from "./uninstall.ts";

function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "uninstall-opencode-")));
  onTestFinished(() => {
    rmSync(path, { force: true, recursive: true });
  });
  return path;
}

/** an OpenCode agent folder holding two recorded agents and one support copy, and the output the run writes */
function installed(): { readonly destination: string } {
  const destination = join(temporaryDirectory(), "agents");
  installManagedFiles(destination, [
    { path: "first-agent.md", content: "first\n", kind: "agent" },
    { path: "second-agent.md", content: "second\n", kind: "agent" },
    { path: ".essential/references/state-systems.md", content: "state\n", kind: "support" },
  ], { harness: "opencode" });
  return { destination };
}

function listing(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort();
}

/** runs the command with its output captured */
function runMain(argv: readonly string[]): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((text) => out.push(String(text)) > 0);
  vi.spyOn(process.stderr, "write").mockImplementation((text) => err.push(String(text)) > 0);
  const code = main([...argv]);
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("cmd:uninstall for opencode", () => {
  it("should remove exactly the recorded files and say which plugins entry to delete", () => {
    const { destination } = installed();
    writeFileSync(join(destination, "mine.md"), "the user's own agent\n");
    const result = runMain(["--harness", "opencode", "--destination", destination]);

    expect([result.code, result.stderr, listing(destination)]).toEqual([0, "", ["mine.md"]]);
    expect(result.stdout).toContain('replace <marketplace-checkout> with the checkout it was installed from and match any options you set:\n{"package":"<marketplace-checkout>/scripts/opencode"}\n');
  });

  it("should keep an agent the user edited and exit 1", () => {
    const { destination } = installed();
    writeFileSync(join(destination, "first-agent.md"), "edited\n");
    const result = runMain(["--harness=opencode", `--destination=${destination}`]);

    expect([result.code, listing(destination).includes("first-agent.md")]).toEqual([1, true]);
  });

  it("should default to the agents folder under the OpenCode config folder", () => {
    const configHome = temporaryDirectory();
    vi.stubEnv("XDG_CONFIG_HOME", configHome);
    const destination = join(configHome, "opencode/agents");
    installManagedFiles(destination, [{ path: "first-agent.md", content: "first\n", kind: "agent" }], { harness: "opencode" });
    const result = runMain(["--harness", "opencode"]);

    expect([result.code, existsSync(join(destination, "first-agent.md"))]).toEqual([0, false]);
  });

  it("should print no plugins entry for another harness", () => {
    const destination = join(temporaryDirectory(), "agents");
    installManagedFiles(destination, [{ path: "first-agent.md", content: "first\n", kind: "agent" }], { harness: "claude" });
    const result = runMain(["--harness", "claude", "--destination", destination]);

    expect([result.code, result.stdout.includes("plugins")]).toEqual([0, false]);
  });

  it("should show its usage for --help", () => {
    const result = runMain(["--help"]);

    expect([result.code, result.stdout]).toEqual([0, "usage: uninstall.sh [--harness {claude,codex,grok,opencode}] [--destination DESTINATION]\n"]);
  });

  it.each([
    { case: "an unknown flag", argv: ["--bogus"], message: "unrecognized argument: --bogus" },
    { case: "a harness it does not know", argv: ["--harness", "other"], message: "invalid harness: other" },
    { case: "a flag with no value", argv: ["--destination"], message: "argument --destination: expected one argument" },
    { case: "a flag whose value looks like another flag", argv: ["--harness", "--destination"], message: "argument --harness: expected one argument" },
    { case: "an empty value", argv: ["--destination="], message: "argument --destination: expected one argument" },
  ])("should exit 2 for $case", ({ argv, message }) => {
    const result = runMain(argv);

    expect([result.code, result.stdout, result.stderr]).toEqual([2, "", expect.stringContaining(`uninstall: ${message}`)]);
  });
});

describe("fn:defaultAgentDestination", () => {
  it("should place OpenCode agents under the OpenCode config folder", () => {
    vi.stubEnv("XDG_CONFIG_HOME", "/xdg");

    expect(defaultAgentDestination("opencode")).toBe("/xdg/opencode/agents");
  });
});

describe("fn:isHarnessName", () => {
  it.each([["opencode", true], ["claude", true], ["other", false]] as const)("should answer %s with %s", (name, answer) => {
    expect(isHarnessName(name)).toBe(answer);
  });
});
