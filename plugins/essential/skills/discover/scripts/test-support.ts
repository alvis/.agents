import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { onTestFinished } from "vitest";

import { RenderError } from "./render-page/error.ts";

/** Result of one Bun subprocess run, mirroring spawnSync's observed fields. */
interface BunRunResult {
  exitCode: number;
  stderr: string;
  stdout: string;
}

/**
 * creates a unique temporary directory that is removed when the test calling it finishes.
 * @returns absolute path of the created directory
 */
export async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "discover-test-"));
  onTestFinished(() => rm(path, { force: true, recursive: true }));

  return path;
}
/**
 * passes a value off as the type it fails to be.
 *
 * a board is JSON written by hand, so the renderer meets shapes the compiler
 * would never let a caller build. Naming that once keeps the wrong value
 * visible in the test and the cast out of it.
 * @param value the wrong value, as the data file would hold it
 * @returns the same value under the type the code under test asks for
 */
export function malformed<T>(value: unknown): T {
  return value as T;
}
/**
 * copies a record without one of its fields, as an author who forgot it would write it.
 * @param record the complete record, left as it is
 * @param field the field to leave out
 * @returns the copy, which holds no such key at all
 */
export function without<T extends object>(record: T, field: keyof T): T {
  const { [field]: _, ...rest } = record;

  return malformed(rest);
}
/**
 * runs a call that must be refused, and returns what the refusal says.
 *
 * only a `RenderError` is a refusal: it is what the command line prints to the
 * author. Anything else is a crash, so it is thrown again as it came.
 * @param draw the call under test
 * @returns the message the author would read
 */
export function refusalOf(draw: () => unknown): string {
  try {
    draw();
  } catch (error) {
    if (error instanceof RenderError) return error.message;
    throw error;
  }
  throw new Error("the call was accepted but should have been refused");
}
/**
 * writes one fixture file below a test root, creating parent directories.
 * @param root test root the fixture is relative to
 * @param relative slash-separated path of the fixture below the root
 * @param text full fixture contents
 * @returns absolute path of the written fixture
 */
export async function fixture(
  root: string,
  relative: string,
  text: string,
): Promise<string> {
  const path = join(root, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
  return path;
}

/**
 * reads what one rule of a stylesheet sets.
 *
 * a word the page writes and the sheet has no rule for is drawn unstyled, with
 * nothing else to say so, which is why a missing rule is thrown. A rule starts
 * its own line, so one inside a media query, under a longer selector or in a
 * comment does not count.
 * @param css the stylesheet
 * @param selector the rule's whole selector
 * @returns the declarations between the rule's braces
 */
export function ruleFor(css: string, selector: string): string {
  const rule = css.split(`\n${selector}{`)[1];
  if (rule === undefined) throw new Error(`the stylesheet has no rule for ${selector}`);

  return rule.split("}")[0];
}

/**
 * runs one TypeScript script in a fresh Bun subprocess.
 * @param script path of the script to execute
 * @param args arguments passed through to the script
 * @param environment extra variables layered over the inherited environment
 * @returns exit code and captured output streams
 */
export function runBun(
  script: string,
  args: readonly string[] = [],
  environment: NodeJS.ProcessEnv = {},
): BunRunResult {
  const result = spawnSync("bun", ["run", script, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...environment },
  });
  return {
    exitCode: result.status ?? 1,
    stderr: result.stderr,
    stdout: result.stdout,
  };
}
