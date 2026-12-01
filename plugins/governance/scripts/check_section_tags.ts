#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

/** a block tag alone on an unindented line: lowercase kebab-case, or the `IMPORTANT` guardrail */
const BLOCK_TAG = /^<\/?(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|IMPORTANT)>$/;
/** an ATX heading of any level */
const HEADING = /^#{1,6}(?:\s|$)/;
/** a title or `##` heading, which a section tag may not cross because `##` delimits sections */
const SECTION_HEADING = /^#{1,2}(?:\s|$)/;
/** a fence opener; CommonMark forbids a backtick in a backtick fence's info string, so such a line is inline code */
const FENCE_OPENER = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
/** guardrail and output-contract tags, which nest inside a section tag and never stand in for one */
const NESTED_ONLY = new Set(["IMPORTANT", "report"]);

/** one section-tag violation in a Markdown document */
export interface SectionTagIssue {
  /** path of the scanned document */
  readonly path: string;
  /** one-based line of the offending construct */
  readonly line: number;
  /** what the author must change */
  readonly message: string;
}

/** an open block tag awaiting its close */
interface OpenTag {
  /** tag name as written */
  readonly name: string;
  /** one-based line of the opener */
  readonly line: number;
}

/**
 * checks that every content line of a skill, direction, or agent body sits inside a balanced semantic block tag that never crosses a section heading.
 * @param path document path reported with each issue
 * @param source Markdown text of the document
 * @returns issues in document order
 */
export function sectionTagIssues(
  path: string,
  source: string,
): SectionTagIssue[] {
  const issues: SectionTagIssue[] = [];
  const open: OpenTag[] = [];
  const lines = source.split(/\r\n|\r|\n/);
  const bodyStart = frontmatterEnd(lines);
  // fence state and the untagged-run flag change line by line, so they must be reassignable
  let fence = "";
  let untaggedRun = false;
  for (const [index, line] of lines.entries()) {
    if (index < bodyStart) continue;
    const number = index + 1;
    const opener = FENCE_OPENER.exec(line);
    const fenceMarker = opener?.[1] ?? opener?.[2] ?? "";
    if (fence) {
      if (
        fenceMarker.startsWith(fence.charAt(0)) &&
        fenceMarker.length >= fence.length &&
        line.trim() === fenceMarker
      )
        fence = "";
      continue;
    }
    if (HEADING.test(line)) {
      untaggedRun = false;
      const crossed = open[0];
      if (SECTION_HEADING.test(line) && crossed) {
        issues.push({
          path,
          line: crossed.line,
          message: `<${crossed.name}> is still open at the heading on line ${number}; close it before the next section.`,
        });
        open.length = 0;
      }
    } else if (BLOCK_TAG.test(line)) {
      untaggedRun = false;
      const closing = line.startsWith("</");
      const name = line.slice(closing ? 2 : 1, -1);
      if (!closing) {
        if (open.length === 0 && NESTED_ONLY.has(name))
          issues.push({
            path,
            line: number,
            message: `<${name}> must nest inside a tag naming the section's role.`,
          });
        open.push({ name, line: number });
      }
      else if (open.at(-1)?.name === name) open.pop();
      else
        issues.push({
          path,
          line: number,
          message: `</${name}> does not close the innermost open tag${open.length ? ` <${open.at(-1)?.name}>` : ""}.`,
        });
    } else if (line.trim() !== "") {
      if (fenceMarker) fence = fenceMarker;
      if (open.length === 0 && !untaggedRun)
        issues.push({
          path,
          line: number,
          message:
            "content outside a semantic block tag; enclose the section body in a tag naming its role.",
        });
      untaggedRun = open.length === 0;
    }
  }
  for (const tag of open)
    issues.push({ path, line: tag.line, message: `<${tag.name}> is never closed.` });
  return issues;
}

/**
 * collects the skill entry points, direction files, and agent bodies beneath the given paths.
 * @param paths files or directories to walk recursively
 * @returns sorted, deduplicated target paths
 */
export function targetFiles(paths: readonly string[]): string[] {
  const files = new Set<string>();
  // a walked file's `directions` segment counts only below its anchor, so directories above the plugin never qualify it
  const visit = (path: string, anchor: string): void => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path))
        if (name !== "node_modules" && !name.startsWith(".")) visit(join(path, name), anchor);
    } else if (isTarget(path, anchor)) files.add(path);
  };
  for (const path of paths) visit(path, statSync(path).isDirectory() ? anchorOf(resolve(path)) : "");
  return [...files].sort();
}

/**
 * finds the directory a walked root's `directions` segments are judged below.
 * @param root absolute scanned directory
 * @returns the nearest plugin root at or above the scanned directory, else its parent
 */
function anchorOf(root: string): string {
  for (let dir = root; dir !== dirname(dir); dir = dirname(dir))
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
  return dirname(root);
}

/**
 * prints section-tag issues for the given paths and fails when any exist.
 * @param args command line arguments naming files or directories to scan
 * @returns exit code, 2 on usage errors and 1 when issues exist
 */
export function main(args = Bun.argv.slice(2)): number {
  if (args.length === 0) {
    process.stderr.write("usage: check_section_tags.ts paths [paths ...]\n");
    return 2;
  }
  const issues = targetFiles(args).flatMap((path) =>
    sectionTagIssues(path, readFileSync(path, "utf8")),
  );
  for (const issue of issues)
    process.stdout.write(`${issue.path}:${issue.line}: ${issue.message}\n`);
  return issues.length > 0 ? 1 : 0;
}

/**
 * finds the first body line after YAML frontmatter.
 * @param lines document lines
 * @returns zero-based index of the first body line
 */
function frontmatterEnd(lines: readonly string[]): number {
  if (lines[0] !== "---") return 0;
  const close = lines.indexOf("---", 1);
  return close === -1 ? 0 : close + 1;
}

/**
 * decides whether a file is a skill entry point, a direction at any depth under a `directions` directory, or an agent body.
 * @param path candidate file path
 * @param anchor directory the `directions` segment must sit below, or empty to judge the path as given
 * @returns true when the section-tag convention governs the file
 */
function isTarget(path: string, anchor: string): boolean {
  const name = basename(path);
  const directory = dirname(anchor ? relative(anchor, path) : path);
  return (
    name === "SKILL.md" ||
    (name.endsWith(".md") && directory.split(sep).includes("directions")) ||
    (name === "base.md" && basename(dirname(dirname(resolve(path)))) === "agents")
  );
}

if (import.meta.main) process.exit(main());
