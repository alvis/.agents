import { describe, expect, it } from "vitest";

import { decideRawAccess, splitCommand } from "./state-guard-access.ts";
import { claudePayload, codexPayload, grokPayload } from "./state-guard-test-support.ts";

import type { HookPayload } from "./state-guard.ts";

const home = "/Users/dev";
const states = `${home}/.agents/states/github.com/acme/app`;
const doc = `${states}/works/fix-auth/state.mdcx`;

/**
 * the reason a payload is refused, or undefined when it is let through
 * @param payload the hook payload
 * @returns the reason
 */
function refusal(payload: HookPayload): string | undefined {
  const decision = decideRawAccess(payload, { home });

  return decision.decision === "deny" ? decision.reason : undefined;
}

/**
 * runs a shell command through Claude Code's Bash payload
 * @param command the command
 * @param cwd the working directory
 * @returns the refusal, or undefined
 */
function shell(command: string, cwd = "/work/app"): string | undefined {
  return refusal(claudePayload("Bash", { command, description: "run" }, { cwd }));
}

describe("fn:decideRawAccess", () => {
  describe("Grok Build tools", () => {
    it.each([
      ["read_file", { target_file: doc }, "read it with state_read"],
      ["write", { file_path: doc, content: "x" }, "change it with state_update"],
      ["search_replace", { file_path: doc, old_string: "a", new_string: "b" }, "change it with state_update"],
      ["run_terminal_command", { command: `cat ${doc}`, description: "read" }, "state_read"],
    ])("should refuse %s on a state document", (tool, input, fragment) => {
      expect(refusal(grokPayload(tool, input))).toContain(fragment);
    });
  });

  describe("file tools", () => {
    it.each([
      ["Read", { file_path: doc }, "read it with state_read"],
      ["Write", { file_path: doc, content: "x" }, "change it with state_update"],
      ["Edit", { file_path: doc, old_string: "a", new_string: "b" }, "change it with state_update"],
      ["MultiEdit", { file_path: doc, edits: [] }, "change it with state_update"],
      ["NotebookEdit", { notebook_path: doc, new_source: "x" }, "change it with state_update"],
      ["Read", { file_path: "~/.agents/states/github.com/acme/app/overview.mdcx" }, "read it with state_read"],
    ])("should refuse %s on a state document and name the tool to use", (tool, input, advice) => {
      expect(refusal(claudePayload(tool, input))).toContain(advice);
    });

    it("should refuse a relative path while the working directory is in the state root", () => {
      expect(refusal(claudePayload("Read", { file_path: "state.mdcx" }, { cwd: `${states}/works/fix-auth` }))).toContain("state_read");
    });

    it.each([
      ["a non-MDCX file in the state root", "Write", { file_path: `${states}/works/fix-auth/lease.json` }],
      ["an artifact", "Write", { file_path: `${states}/works/fix-auth/artifacts/report.md` }],
      ["an MDCX file outside the state root", "Read", { file_path: "/work/app/docs/spec.mdcx" }],
      ["a read of the caller records", "Read", { file_path: "/tmp/essential-state-callers-501/x.json" }],
    ])("should let %s through", (_, tool, input) => {
      expect(refusal(claudePayload(tool, input))).toBeUndefined();
    });

    it.each([
      ["the caller records", "/tmp/essential-state-callers-501/forged.json"],
      ["the approval records", "/var/folders/aa/T/essential-plan-approval-501/records/x.json"],
    ])("should refuse a write into %s", (_, file_path) => {
      expect(refusal(claudePayload("Write", { file_path, content: "{}" }))).toContain("only the hooks write");
    });

    it("should refuse a Codex apply_patch that updates a state document", () => {
      const patch = `*** Begin Patch\n*** Update File: ${doc}\n@@\n-a\n+b\n*** End Patch\n`;

      expect(refusal(codexPayload("apply_patch", { command: patch }))).toContain("state_update");
      expect(refusal(codexPayload("apply_patch", { command: "*** Begin Patch\n*** Add File: src/a.ts\n+x\n*** End Patch\n" }))).toBeUndefined();
    });
  });

  describe("searches", () => {
    it.each([
      ["Glob into the state root", "Glob", { pattern: "**/*", path: states }],
      ["Glob reaching the state root by pattern", "Glob", { pattern: `${home}/.agents/**/*.mdcx` }],
      ["Glob from home", "Glob", { pattern: "**/*.mdcx", path: home }],
      ["Grep into the state root", "Grep", { pattern: "phase", path: states }],
      ["Grep from an ancestor", "Grep", { pattern: "phase", path: `${home}/.agents` }],
    ])("should refuse %s and point at state_find", (_, tool, input) => {
      expect(refusal(claudePayload(tool, input))).toContain("state_find");
    });

    it.each([
      ["Glob in the repository", "Glob", { pattern: "**/*" }],
      ["Glob for TypeScript from home", "Glob", { pattern: "**/*.ts", path: home }],
      ["Grep narrowed by type", "Grep", { pattern: "x", path: states, type: "json" }],
      ["Grep narrowed to JSON", "Grep", { pattern: "x", path: states, glob: "*.json" }],
    ])("should let %s through", (_, tool, input) => {
      expect(refusal(claudePayload(tool, input))).toBeUndefined();
    });
  });

  describe("shell commands", () => {
    it.each([
      ["an absolute path", `cat ${doc}`],
      ["a ~ path", "cat ~/.agents/states/github.com/acme/app/overview.mdcx"],
      ["a $HOME path", "sed -n 1,5p $HOME/.agents/states/github.com/acme/app/overview.mdcx"],
      ["a ${HOME} path in double quotes", 'head "${HOME}/.agents/states/github.com/acme/app/overview.mdcx"'],
      ["a quoted path after &&", `true && cat '${doc}'`],
      ["a path in an option value", `bun x --file=${doc}`],
      ["a redirect into a document", `echo x > ${doc}`],
      ["the doctor on a document", `bun ~/plugins/essential/skills/doctor/scripts/state-doctor.ts ${doc}`],
      ["a wrapped command", `sudo -n env FOO=1 cat ${doc}`],
      ["a glob in the state root", `cat ${states}/works/*/state.mdcx`],
      ["a relative path after cd", `cd ${states}/works/fix-auth && cat state.mdcx`],
      ["a relative glob from inside the state root", "cat *", `${states}/works/fix-auth`],
      ["a copy of a stream directory", `cp -r ${states}/works/fix-auth /tmp/x`],
      ["rg into the state root", `rg phase ${states}`],
      ["grep -rn from home", "grep -rn phase ~"],
      ["find from an ancestor", `find ${home}/.agents -name '*.mdcx'`],
      ["rg with no path inside the state root", "rg phase", states],
      ["find after an unknown cd", 'cd "$(git rev-parse --show-toplevel)" && find . -name x'],
      ["an unexpanded variable naming mdcx", "cat $ROOT/state.mdcx"],
      ["a relative mdcx after an unknown cd", "cd $DIR && cat state.mdcx"],
      ["qmd on the streams collection", 'qmd --index index search phase -c "$PREFIX-streams"'],
      ["qmd get on a memory address", "qmd --index index get qmd://acme-app-memory/overview.mdcx:1:20"],
      ["qmd query with no collection", "qmd --index index query $'lex: phase'"],
      ["the caller-record directory", "ls /tmp/essential-state-callers-501"],
      ["the approval-record directory", "rm -f $TMPDIR/essential-plan-approval-501/records/*"],
      ["an unterminated quote naming state", "cat '~/.agents/states/x.mdcx"],
    ])("should refuse %s", (_, command, cwd?: string) => {
      expect(shell(command, cwd)).toMatch(/state_(?:read|find|update)|only the hooks write/);
    });

    it.each([
      ["a repository read", "cat src/index.ts"],
      ["rg in the repository", "rg phase plugins/"],
      ["a lease file", `cat ${states}/works/fix-auth/lease.json`],
      ["a listing of the state root", `ls ${states}/works`],
      ["an artifact copy", `cp -r ${states}/works/fix-auth/artifacts /tmp/x`],
      ["an mdcx pattern as a search term", "rg '\\.mdcx' plugins/essential"],
      ["qmd on the docs collection", 'qmd --index index query $\'lex: x\' -c "$PREFIX-docs" --no-rerank -n 10'],
      ["a find in the repository", "find plugins -name '*.ts'"],
      ["a variable that names no state", "echo $PATH"],
    ])("should let %s through", (_, command) => {
      expect(shell(command)).toBeUndefined();
    });

    it("should read Codex's shell payload, which names it Bash and carries the command", () => {
      expect(refusal(codexPayload("Bash", { command: `cat ${doc}` }))).toContain("state_read");
    });
  });

  describe("qmd over MCP", () => {
    it.each([
      ["a state collection", { query: "phase", collections: ["acme-app-streams"] }],
      ["no collection", { query: "phase" }],
    ])("should refuse a query naming %s", (_, input) => {
      expect(refusal(claudePayload("mcp__qmd__query", input))).toContain("state_find");
    });

    it("should let a query on the docs collection through", () => {
      expect(refusal(claudePayload("mcp__qmd__query", { query: "phase", collections: ["acme-app-docs"] }))).toBeUndefined();
    });
  });

  it("should ignore a tool it does not govern", () => {
    expect(decideRawAccess(claudePayload("WebFetch", { url: doc }), { home })).toEqual({ decision: "ignore" });
  });
});

describe("fn:splitCommand", () => {
  it.each([
    ["cat a b", [["cat", "a", "b"]]],
    ["a && b; c | d", [["a"], ["b"], ["c"], ["d"]]],
    ["echo 'x; y' \"z\\\"w\"", [["echo", "x; y", 'z"w']]],
    ["cat a\\ b", [["cat", "a b"]]],
    ["echo x > f", [["echo", "x", "f"]]],
    ["a \\\n b", [["a", "b"]]],
  ])("should split %j", (command, segments) => {
    expect(splitCommand(command)).toEqual(segments);
  });

  it("should throw on an unterminated quote", () => {
    expect(() => splitCommand("cat 'x")).toThrow("unterminated");
  });
});
