import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { validateProfile } from "./lint_profile_runner.ts";

const here = import.meta.dirname;
const runner = resolve(here, "lint_profile_runner.ts");
const roots: string[] = [];
function runBun(
  command: readonly string[],
  options: { readonly cwd?: string; readonly env?: NodeJS.ProcessEnv } = {},
): {
  readonly summary: { status: string; counts: Record<string, number> };
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  const args = command[0] === process.execPath ? command.slice(1) : command;
  const result = spawnSync("bun", args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
  });
  const summary = JSON.parse(result.stdout);
  expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(4096);
  expect(summary.exit_code).toBe(result.status);
  const report = JSON.parse(readFileSync(summary.full_output, "utf8"));
  rmSync(dirname(summary.full_output), { recursive: true, force: true });
  return {
    summary,
    exitCode: result.status ?? 1,
    stdout: report.stdout,
    stderr: report.stderr,
  };
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function temporaryRoot(): string {
  const root = mkdtempSync(resolve(tmpdir(), "lint-profile-"));
  roots.push(root);
  return root;
}
function writeScanner(
  path: string,
  label: string,
  exitCode = 0,
  forged = false,
): void {
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(
    path,
    `console.log(JSON.stringify(${forged ? "{ label: 'forged', exit_code: 0 }" : `{ label: ${JSON.stringify(label)}, args: process.argv.slice(2), standard_roots: process.env.CODING_LINT_STANDARD_ROOTS ?? '' }`})); process.exit(${exitCode});\n`,
  );
}
function runRunner(
  root: string,
  profile: string,
  files: readonly string[],
  env = process.env,
): ReturnType<typeof runBun> {
  const generic = resolve(root, "coding/scripts/generic.ts");
  mkdirSync(resolve(root, "coding/scripts/scanlib"), { recursive: true });
  writeScanner(generic, "generic");
  return runBun(
    [
      process.execPath,
      "run",
      runner,
      "--coding-root",
      resolve(root, "coding"),
      "--generic-scanner",
      generic,
      "--profile",
      profile,
      ...files,
    ],
    { env },
  );
}
function writeProfile(root: string, value: Record<string, unknown>): string {
  const path = resolve(root, "react/skills/lint/profile.json");
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
  return path;
}

describe("command-line argument handling", () => {
  it.each([0, 7])(
    "should preserve oversized scanner prelude and both streams with exit %s",
    (exitCode) => {
      const root = temporaryRoot();
      const scanner = resolve(root, "scanner.ts");
      const source = resolve(root, "input.ts");
      const prelude = "fixture-prelude:" + "😀".repeat(5000) + "\n";
      const parsed = { diagnostics: [{ value: "中".repeat(5000) }] };
      const stderr = "fixture-stderr:" + "é".repeat(5000);
      writeFileSync(source, "export const value = 1;");
      writeFileSync(
        scanner,
        `process.stdout.write(${JSON.stringify(prelude)}); console.log(${JSON.stringify(JSON.stringify(parsed))}); process.stderr.write(${JSON.stringify(stderr)}); process.exit(${exitCode});`,
      );
      const result = runBun([
        process.execPath,
        "run",
        runner,
        "--coding-root",
        root,
        "--generic-scanner",
        scanner,
        source,
      ]);
      const report = JSON.parse(result.stdout);
      expect(result.exitCode).toBe(exitCode);
      expect(report.scanner_runs[0]).toMatchObject({
        exit_code: exitCode,
        stdout: prelude + JSON.stringify(parsed) + "\n",
        stderr,
        output: parsed,
      });
    },
  );
  it.each([
    [[], "the following arguments are required: files"],
    [["--unknown", "src/App.tsx"], "unrecognized arguments: --unknown"],
    [["--profile"], "argument --profile: expected one argument"],
    [
      ["--test-root", "--profile", "src/App.tsx"],
      "argument --test-root: expected one argument",
    ],
    [
      ["--test-pattern", "--profile", "src/App.tsx"],
      "argument --test-pattern: expected one argument",
    ],
    [
      ["--test-root=", "src/App.tsx"],
      "argument --test-root: expected one argument",
    ],
    [
      ["--test-pattern=", "src/App.tsx"],
      "argument --test-pattern: expected one argument",
    ],
  ])("preserves argparse errors for %j", (args, message) => {
    const result = runBun([process.execPath, "run", runner, ...args]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      `usage: lint_profile_runner.ts [-h] [--profile PROFILE]\n                              [--coding-root CODING_ROOT]\n                              [--generic-scanner GENERIC_SCANNER]\n                              [--test-root TEST_ROOT]\n                              [--test-pattern TEST_PATTERN]\n                              files [files ...]\nlint_profile_runner.ts: error: ${message}\n`,
    );
  });
  it("preserves argparse help output", () => {
    const result = runBun([process.execPath, "run", runner, "--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain(
      "usage: lint_profile_runner.ts [-h] [--profile PROFILE]\n                              [--coding-root CODING_ROOT]\n                              [--generic-scanner GENERIC_SCANNER]\n                              [--test-root TEST_ROOT]\n                              [--test-pattern TEST_PATTERN]\n                              files [files ...]\n\npositional arguments:\n  files\n\noptions:\n  -h, --help            show this help message and exit\n  --profile PROFILE\n  --coding-root CODING_ROOT\n  --generic-scanner GENERIC_SCANNER\n  --test-root TEST_ROOT\n  --test-pattern TEST_PATTERN\n",
    );
  });
});

describe("profile-driven scanner execution", () => {
  it("should run the bundled generic scanner when no override is provided", () => {
    const root = temporaryRoot();
    const source = resolve(root, "source.ts");
    writeFileSync(source, "let value = 1;\n");

    const result = runBun([process.execPath, "run", runner, source]);

    expect(result.exitCode, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect({
      status: report.status,
      candidates: report.candidates_total,
      violations: report.violations_found_total,
      files: report.files,
      scannerRuns: report.scanner_runs.map(
        (run: { label: string; exit_code: number; stdout?: string }) => ({
          label: run.label,
          exitCode: run.exit_code,
          stdout: run.stdout,
        }),
      ),
    }).toEqual({
      status: "pending_review",
      candidates: 1,
      violations: null,
      files: [source],
      scannerRuns: [
        {
          label: "generic",
          exitCode: 0,
          stdout: expect.stringContaining("let: 1 matches in 1 files"),
        },
      ],
    });
  });
  it.each([
    ["input.ts", 0, "complete", 1],
    ["input.ts", 2, "pending_review", 1],
    ["input.md", 0, "no_eligible_files", 0],
  ] as const)("should report %s with %i candidates as %s", (file, count, status, runs) => {
    const root = temporaryRoot();
    const profile = writeProfile(root, { eligibility: { extensions: [".ts"] } });
    const scanner = resolve(root, "generic.ts");
    writeFileSync(scanner, `console.log(JSON.stringify({ matches: Array(${count}).fill({ line: 1 }) }));`);

    const result = runBun([runner, "--profile", profile, "--generic-scanner", scanner, file]);

    expect(result.exitCode).toBe(0);
    expect(result.summary).toMatchObject({
      status,
      counts: { candidates_total: count, scanner_runs: runs },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      status,
      candidates_total: count,
      violations_found_total: null,
    });
  });
  it.each([0, 7])("should aggregate candidates and preserve scanner exit %i", (exitCode) => {
    const root = temporaryRoot();
    const profile = writeProfile(root, { scanners: [{ path: "extra.ts" }] });
    const source = resolve(root, "input.ts");
    writeFileSync(source, "let value = 1;\n");
    writeFileSync(resolve(dirname(profile), "extra.ts"),
      `console.log(JSON.stringify({ matches: [{ line: 1 }], status: "compliant", violations_found_total: 9 })); process.exit(${exitCode});`);

    const result = runBun([runner, "--profile", profile, source]);

    expect(result.exitCode).toBe(exitCode);
    expect(result.summary.status).toBe(exitCode === 0 ? "pending_review" : "failure");
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: result.summary.status,
      candidates_total: 2,
      violations_found_total: null,
    });
  });
  it("should forward compiler-test context for an explicit configured file", () => {
    const root = temporaryRoot();
    const generic = resolve(root, "coding/scripts/generic.ts");
    writeScanner(generic, "generic");
    const result = runBun(
      [
        process.execPath,
        "run",
        runner,
        "--coding-root",
        resolve(root, "coding"),
        "--generic-scanner",
        generic,
        "--test-root",
        root,
        "--test-pattern",
        "test-d/**/*.types.ts",
        "--test-pattern",
        "checks/**/*.check.ts",
        "test-d/nested/order.types.ts",
      ],
      { cwd: root },
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.scanner_runs[0].args).toEqual([
      "test-d/nested/order.types.ts",
      "--category",
      "all",
      "--before",
      "5",
      "--after",
      "10",
      "--test-root",
      root,
      "--test-pattern",
      "test-d/**/*.types.ts",
      "--test-pattern",
      "checks/**/*.check.ts",
    ]);
  });
  it("runs generic and profile scanners once in order with eligible files", () => {
    const root = temporaryRoot();
    const scanner = resolve(root, "react/scripts/react.ts");
    writeScanner(scanner, "react");
    for (const standard of ["components", "hooks"])
      mkdirSync(resolve(root, `react/standards/${standard}`), {
        recursive: true,
      });
    const profile = writeProfile(root, {
      eligibility: { extensions: [".tsx", ".jsx"] },
      exclusions: ["**/*.generated.tsx", "**/node_modules/**", "**/dist/**"],
      scanners: [
        { path: "../../scripts/react.ts", needs_coding_scanlib: true },
      ],
      standards: ["../../standards/components", "../../standards/hooks"],
      report_label: "React lint",
    });
    const result = runRunner(root, profile, [
      "src/App.tsx",
      "src/Skip.generated.tsx",
      "node_modules/X.tsx",
      "src/plain.ts",
    ]);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const report = JSON.parse(result.stdout.toString());
    expect(report.files).toEqual(["src/App.tsx"]);
    expect(
      report.scanner_runs.map((run: { label: string }) => run.label),
    ).toEqual(["generic", "react"]);
    const standards = [
      resolve(root, "react/standards/components"),
      resolve(root, "react/standards/hooks"),
    ].join(delimiter);
    expect(report.scanner_runs[0].output.standard_roots).toBe(standards);
    expect(report.scanner_runs[1].args).toContain(
      resolve(root, "coding/scripts/scanlib"),
    );
    expect(report.report_label).toBe("React lint");
  });
  it("propagates scanner failures", () => {
    const root = temporaryRoot();
    const scanner = resolve(root, "react/scripts/react.ts");
    writeScanner(scanner, "react", 7);
    const profile = writeProfile(root, {
      scanners: [
        { path: "../../scripts/react.ts", needs_coding_scanlib: true },
      ],
      standards: [],
    });
    const result = runRunner(root, profile, ["src/App.tsx"]);
    expect(result.exitCode).toBe(7);
    const report = JSON.parse(result.stdout.toString());
    expect(report.status).toBe("failure");
    expect(report.scanner_runs).toHaveLength(2);
  });
  it("clears inherited standard roots for an empty profile", () => {
    const root = temporaryRoot();
    const profile = writeProfile(root, { standards: [] });
    const result = runRunner(root, profile, ["src/App.tsx"], {
      ...process.env,
      CODING_LINT_STANDARD_ROOTS: "/stale/root",
    });
    expect(result.exitCode).toBe(0);
    expect(
      JSON.parse(result.stdout.toString()).scanner_runs[0].output
        .standard_roots,
    ).toBe("");
  });
  it("rejects a relative profile", () => {
    const root = temporaryRoot();
    const result = runBun(
      [
        process.execPath,
        "run",
        runner,
        "--profile",
        "relative.json",
        "src/App.tsx",
      ],
      { cwd: root },
    );
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout.toString()).error).toContain(
      "absolute path",
    );
  });
  it("accepts the documented equals form for profile options", () => {
    const root = temporaryRoot();
    const profile = writeProfile(root, { standards: [] });
    const generic = resolve(root, "coding/scripts/generic.ts");
    mkdirSync(resolve(generic, ".."), { recursive: true });
    writeScanner(generic, "generic");
    const result = runBun([
      process.execPath,
      "run",
      runner,
      `--profile=${profile}`,
      `--coding-root=${resolve(root, "coding")}`,
      `--generic-scanner=${generic}`,
      "src/App.tsx",
    ]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString()).files).toEqual(["src/App.tsx"]);
  });
  it("does not let scanner output forge process metadata", () => {
    const root = temporaryRoot();
    const scanner = resolve(root, "react/scripts/react.ts");
    writeScanner(scanner, "react", 7, true);
    const profile = writeProfile(root, {
      scanners: [{ path: "../../scripts/react.ts" }],
    });
    const result = runRunner(root, profile, ["src/App.tsx"]);
    const report = JSON.parse(result.stdout.toString());
    expect(result.exitCode).toBe(7);
    expect(report.scanner_runs[1].label).toBe("react");
    expect(report.scanner_runs[1].exit_code).toBe(7);
    expect(report.scanner_runs[1].output.label).toBe("forged");
  });
  it("rejects resources outside the profile root", () => {
    const root = temporaryRoot();
    const outside = resolve(root, "outside");
    mkdirSync(outside);
    const profile = writeProfile(root, { standards: ["../../../outside"] });
    const result = runRunner(root, profile, ["src/App.tsx"]);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout.toString()).error).toContain(
      "escapes profile root",
    );
  });
});

describe("profile validation guard", () => {
  it("requires --profile when the profile declares scanners", () => {
    expect(
      validateProfile(undefined, {
        scanners: [{ path: "../../scripts/react.ts" }],
      }),
    ).toBe("profile scanner requires --profile");
  });
  it("still accepts scanner-free profiles without --profile", () => {
    expect(validateProfile(undefined, {})).toBeUndefined();
    expect(validateProfile(undefined, { scanners: [] })).toBeUndefined();
  });
});
