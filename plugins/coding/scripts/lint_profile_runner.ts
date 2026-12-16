import { existsSync, readFileSync, statSync } from "node:fs";
import {
  basename,
  delimiter,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

import { runBoundedCli } from "./cli-report.ts";

import type { OutputSinks } from "./analyze-typescript/contracts.ts";

interface ProfileScanner {
  readonly path: string;
  readonly needs_coding_scanlib?: boolean;
}
interface Profile {
  readonly eligibility?: { readonly extensions?: readonly string[] };
  readonly exclusions?: readonly string[];
  readonly standards?: readonly string[];
  readonly scanners?: readonly ProfileScanner[];
  readonly report_label?: string;
}
interface ScannerRun {
  readonly label: string;
  readonly args: readonly string[];
  readonly exit_code: number;
  readonly output?: Record<string, unknown>;
  readonly stdout?: string;
  readonly stderr?: string;
}

function matchesGlob(path: string, pattern: string): boolean {
  return (
    new Bun.Glob(pattern).match(path) ||
    (pattern.startsWith("**/") && new Bun.Glob(pattern.slice(3)).match(path))
  );
}
/**
 * Filters candidate files down to those a lint run should scan: matching the
 * profile's extension list and none of its exclusion globs.
 *
 * @param files - candidate file paths
 * @param profile - lint profile supplying eligibility and exclusions
 * @returns the paths that remain eligible for scanning
 */
export function eligibleFiles(
  files: readonly string[],
  profile: Profile,
): string[] {
  const extensions = profile.eligibility?.extensions ?? [];
  const exclusions = profile.exclusions ?? [];
  return files.filter(
    (file) =>
      (extensions.length === 0 ||
        extensions.some((extension) => file.endsWith(extension))) &&
      !exclusions.some((pattern) => matchesGlob(file, pattern)),
  );
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return (
    path === "" ||
    (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path))
  );
}
function declaresScanners(profile: unknown): boolean {
  return (
    profile !== null &&
    typeof profile === "object" &&
    !Array.isArray(profile) &&
    ((profile as Profile).scanners?.length ?? 0) > 0
  );
}
function profileRoot(profilePath: string): string {
  let directory = dirname(profilePath);
  while (basename(directory) !== "skills") {
    const parent = dirname(directory);
    if (parent === directory) return resolve(dirname(profilePath), "../..");
    directory = parent;
  }
  return dirname(directory);
}
/**
 * Validates a parsed lint profile against its own file location: every
 * standard and scanner must exist and stay inside the profile's root.
 *
 * @param profilePath - absolute path the profile was read from, if any
 * @param profile - the parsed profile value
 * @returns a failure message, or undefined when the profile is valid
 */
export function validateProfile(
  profilePath: string | undefined,
  profile: unknown,
): string | undefined {
  if (profilePath === undefined)
    return declaresScanners(profile)
      ? "profile scanner requires --profile"
      : undefined;
  if (!isAbsolute(profilePath)) return "--profile must be an absolute path";
  if (profile === null || typeof profile !== "object" || Array.isArray(profile))
    return "profile must contain a JSON object";
  const value = profile as Profile;
  if (
    value.eligibility !== undefined &&
    (typeof value.eligibility !== "object" ||
      !Array.isArray(value.eligibility.extensions ?? []))
  )
    return "profile eligibility.extensions must be a list";
  if (!Array.isArray(value.exclusions ?? []))
    return "profile exclusions must be a list";
  if (!Array.isArray(value.standards ?? []))
    return "profile standards must be a list";
  if (!Array.isArray(value.scanners ?? []))
    return "profile scanners must be a list";
  const root = profileRoot(profilePath);
  const base = dirname(profilePath);
  for (const item of value.standards ?? []) {
    if (typeof item !== "string")
      return "profile standards entries must be strings";
    const target = resolve(base, item);
    if (!existsSync(target) || !statSync(target).isDirectory())
      return `profile standard does not exist: ${item}`;
    if (!inside(root, target))
      return `profile standard escapes profile root: ${item}`;
  }
  for (const item of value.scanners ?? []) {
    if (
      item === null ||
      typeof item !== "object" ||
      typeof item.path !== "string"
    )
      return "profile scanners entries must contain a path";
    const target = resolve(base, item.path);
    if (!existsSync(target) || !statSync(target).isFile())
      return `profile scanner does not exist: ${item.path}`;
    if (!inside(root, target))
      return `profile scanner escapes profile root: ${item.path}`;
  }
  return undefined;
}

function scannerResult(
  script: string,
  args: readonly string[],
  label: string,
  env: Record<string, string | undefined>,
): [ScannerRun, number] {
  try {
    const result = Bun.spawnSync([process.execPath, "run", script, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env,
    });
    const stdout = result.stdout.toString();
    const stderr = result.stderr.toString();
    const exitCode = result.exitCode;
    let output: ScannerRun["output"];
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    if (lines.length > 0) {
      try {
        const emitted = JSON.parse(lines.at(-1) ?? "");
        if (
          emitted !== null &&
          typeof emitted === "object" &&
          !Array.isArray(emitted)
        )
          output = emitted as Record<string, unknown>;
      } catch { /* non-JSON scanner output remains available verbatim */ }
    }
    return [{ label, args, exit_code: exitCode, output, stdout: stdout || undefined, stderr: stderr || undefined }, exitCode];
  } catch (error) {
    return [
      {
        label,
        args,
        exit_code: 1,
        stderr: (error as Error).message,
      },
      1,
    ];
  }
}

function failure(message: string, stdout: (text: string) => void): number {
  stdout(
    JSON.stringify({
      candidates_total: 0,
      violations_found_total: null,
      status: "failure",
      report_label: "Coding lint",
      files: [],
      standards: [],
      scanner_runs: [],
      error: message,
    }) + "\n",
  );
  return 2;
}

interface Arguments {
  readonly profile?: string;
  readonly codingRoot: string;
  readonly genericScanner: string;
  readonly testRoot?: string;
  readonly testPatterns: readonly string[];
  readonly files: readonly string[];
}
type ParsedArguments =
  | { readonly kind: "arguments"; readonly value: Arguments }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "help" };

const program = basename(import.meta.url);
const usage = `usage: ${program} [-h] [--profile PROFILE]\n${" ".repeat(program.length + 8)}[--coding-root CODING_ROOT]\n${" ".repeat(program.length + 8)}[--generic-scanner GENERIC_SCANNER]\n${" ".repeat(program.length + 8)}[--test-root TEST_ROOT]\n${" ".repeat(program.length + 8)}[--test-pattern TEST_PATTERN]\n${" ".repeat(program.length + 8)}files [files ...]`;
const help = `${usage}\n\npositional arguments:\n  files\n\noptions:\n  -h, --help            show this help message and exit\n  --profile PROFILE\n  --coding-root CODING_ROOT\n  --generic-scanner GENERIC_SCANNER\n  --test-root TEST_ROOT\n  --test-pattern TEST_PATTERN\n`;

function parseArgs(argv: readonly string[]): ParsedArguments {
  const here = import.meta.dirname;
  let profile: string | undefined;
  let codingRoot = resolve(here, "..");
  let genericScanner = resolve(here, "scanlib/core.ts");
  let testRoot: string | undefined;
  const testPatterns: string[] = [];
  const files: string[] = [];
  let positionalOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    if (positionalOnly) files.push(argument);
    else if (argument === "--") positionalOnly = true;
    else if (argument === "-h" || argument === "--help")
      return { kind: "help" };
    else if (argument === "--profile") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-"))
        return {
          kind: "error",
          message: "argument --profile: expected one argument",
        };
      profile = value;
      index += 1;
    } else if (argument.startsWith("--profile="))
      profile = argument.slice("--profile=".length);
    else if (argument === "--coding-root") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-"))
        return {
          kind: "error",
          message: "argument --coding-root: expected one argument",
        };
      codingRoot = value;
      index += 1;
    } else if (argument.startsWith("--coding-root="))
      codingRoot = argument.slice("--coding-root=".length);
    else if (argument === "--generic-scanner") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-"))
        return {
          kind: "error",
          message: "argument --generic-scanner: expected one argument",
        };
      genericScanner = value;
      index += 1;
    } else if (argument.startsWith("--generic-scanner="))
      genericScanner = argument.slice("--generic-scanner=".length);
    else if (argument === "--test-root") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-"))
        return {
          kind: "error",
          message: "argument --test-root: expected one argument",
        };
      testRoot = value;
      index += 1;
    } else if (argument.startsWith("--test-root=")) {
      const value = argument.slice("--test-root=".length);
      if (value === "")
        return {
          kind: "error",
          message: "argument --test-root: expected one argument",
        };
      testRoot = value;
    } else if (argument === "--test-pattern") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-"))
        return {
          kind: "error",
          message: "argument --test-pattern: expected one argument",
        };
      testPatterns.push(value);
      index += 1;
    } else if (argument.startsWith("--test-pattern=")) {
      const value = argument.slice("--test-pattern=".length);
      if (value === "")
        return {
          kind: "error",
          message: "argument --test-pattern: expected one argument",
        };
      testPatterns.push(value);
    } else if (argument.startsWith("-"))
      return {
        kind: "error",
        message: `unrecognized arguments: ${argument}`,
      };
    else files.push(argument);
  }
  if (files.length === 0)
    return {
      kind: "error",
      message: "the following arguments are required: files",
    };
  return {
    kind: "arguments",
    value: {
      profile,
      codingRoot,
      genericScanner,
      testRoot,
      testPatterns,
      files,
    },
  };
}

/**
 * Runs the lint profile: validates inputs, filters eligible files, executes
 * the generic scanner and every profile scanner in order, and emits one JSON
 * report.
 *
 * @param argv - command-line arguments; defaults to `process.argv.slice(2)`
 * @param sinks - optional complete-output destinations for embedding callers
 * @returns the process exit code
 */
export function main(argv: readonly string[] = process.argv.slice(2), sinks: OutputSinks = {}): number {
  const stdout = sinks.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = sinks.stderr ?? ((text: string) => process.stderr.write(text));
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    stdout(help);
    return 0;
  }
  if (parsed.kind === "error") {
    stderr(`${usage}\n${program}: error: ${parsed.message}\n`);
    return 2;
  }
  const args = parsed.value;
  if (args.profile !== undefined && !isAbsolute(args.profile))
    return failure("--profile must be an absolute path", stdout);
  const profilePath =
    args.profile === undefined ? undefined : resolve(args.profile);
  let profile: Profile = {};
  if (profilePath !== undefined) {
    try {
      profile = JSON.parse(readFileSync(profilePath, "utf8")) as Profile;
    } catch (error) {
      return failure(`unable to read profile: ${(error as Error).message}`, stdout);
    }
  }
  const validation = validateProfile(profilePath, profile);
  if (validation !== undefined) return failure(validation, stdout);
  const files = eligibleFiles(args.files, profile);
  const standards =
    profilePath === undefined
      ? []
      : (profile.standards ?? []).map((item) =>
          resolve(dirname(profilePath), item),
        );
  const runs: ScannerRun[] = [];
  function finish(exitCode: number): number {
    const candidates = runs.reduce((total, run) => total + countCandidates(run), 0);
    stdout(JSON.stringify({
      status: getScanStatus(exitCode, files.length, candidates),
      candidates_total: candidates,
      // only the subsequent standards review can confirm violations
      violations_found_total: null,
      report_label: profile.report_label ?? "Coding lint",
      files,
      standards,
      scanner_runs: runs,
    }) + "\n");
    return exitCode;
  }
  if (files.length === 0) return finish(0);
  const common = [
    ...files,
    "--category",
    "all",
    "--before",
    "5",
    "--after",
    "10",
  ];
  const env = {
    ...process.env,
    CODING_LINT_STANDARD_ROOTS: standards.join(delimiter),
  };
  const genericArgs = [
    ...common,
    ...(args.testRoot === undefined ? [] : ["--test-root", args.testRoot]),
    ...args.testPatterns.flatMap((pattern) => ["--test-pattern", pattern]),
  ];
  let [run, exitCode] = scannerResult(
    resolve(args.genericScanner),
    genericArgs,
    "generic",
    env,
  );
  runs.push(run);
  if (exitCode !== 0) return finish(exitCode);
  for (const scanner of profile.scanners ?? []) {
    if (profilePath === undefined)
      return failure("profile scanner requires --profile", stdout);
    const scannerPath = resolve(dirname(profilePath), scanner.path);
    const scannerArgs = scanner.needs_coding_scanlib
      ? ["--scanlib", resolve(args.codingRoot, "scripts/scanlib"), ...common]
      : common;
    [run, exitCode] = scannerResult(
      scannerPath,
      scannerArgs,
      extname(scannerPath) === ""
        ? (scannerPath.split(/[\\/]/).at(-1) ?? scannerPath)
        : (scannerPath
            .split(/[\\/]/)
            .at(-1)
            ?.replace(/\.[^.]+$/, "") ?? scannerPath),
      env,
    );
    runs.push(run);
    if (exitCode !== 0) return finish(exitCode);
  }
  return finish(0);
}

function getScanStatus(exitCode: number, fileCount: number, candidates: number): string {
  if (exitCode !== 0) return "failure";
  if (fileCount === 0) return "no_eligible_files";
  return candidates > 0 ? "pending_review" : "complete";
}

function countCandidates(run: ScannerRun): number {
  if (Array.isArray(run.output?.matches)) return run.output.matches.length;
  // only count scanlib's final summary because source excerpts can contain counts
  const sections = run.stdout?.split(/^=== Summary ===\r?$/m);
  if (!sections || sections.length < 2) return 0;
  const summary = sections.at(-1) ?? "";
  const rows = summary.matchAll(/^  [^:\r\n]+: (\d+) matches in \d+ files\r?$/gm);
  return Array.from(rows).reduce((total, row) => total + Number(row[1]), 0);
}

if (import.meta.main) process.exitCode = await runBoundedCli(process.argv.slice(2), main);
