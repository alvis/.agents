/**
 * selects the changed language files Coding's standards govern for the pull-request publication reminder
 */

import { extname } from "node:path";

import type { StandardsGroup } from "./publication-reminder.ts";

/** a language Coding holds standards for */
interface Language {
  /** file extensions, with the dot, written in the language */
  readonly extensions: readonly string[];
  /** the language's scan, relative to the plugin root */
  readonly scan: string;
}

const LANGUAGES: readonly Language[] = [
  { extensions: [".ts", ".tsx", ".mts", ".cts"], scan: "standards/typescript/scan.md" },
  { extensions: [".py"], scan: "standards/python/scan.md" },
  { extensions: [".rs"], scan: "standards/rust/scan.md" },
];

/**
 * groups the changed TypeScript, Python, and Rust files under their language scan
 * @param files absolute paths of the changed files
 * @returns one group per language, empty when the change touches none of its files
 */
export function match(files: readonly string[]): readonly StandardsGroup[] {
  return LANGUAGES.map(({ extensions, scan }) => ({
    files: files.filter((file) => extensions.includes(extname(file))),
    scans: [scan],
  }));
}
