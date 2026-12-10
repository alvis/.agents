/**
 * selects the changed Next.js project and stylesheet files Web's standards govern for the pull-request publication
 * reminder, which the Coding plugin's `hooks/scripts/publication-reminder.ts` loads
 */

import { existsSync } from "node:fs";
import { dirname, extname, join } from "node:path";

import type { StandardsGroup } from "../../../coding/hooks/scripts/publication-reminder.ts";

const NEXT_CONFIGS = ["next.config.js", "next.config.mjs", "next.config.cjs", "next.config.ts", "next.config.mts"];
const NEXT_SCANS = ["standards/testing/scan.md", "standards/design/scan.md"];
const CSS_SCANS = ["standards/css/scan.md", "standards/design/scan.md", "standards/theming/scan.md"];

/**
 * groups the changed stylesheets under the CSS, design, and theming scans, and every other changed file inside a
 * Next.js package, one whose nearest `package.json` directory also holds a `next.config.*`, under the testing and
 * design scans
 * @param files absolute paths of the changed files
 * @param root the repository root, where the package search stops
 * @returns the Next.js file group and the stylesheet group, each empty when the change touches none of its files
 */
export function match(files: readonly string[], root: string): readonly StandardsGroup[] {
  const isInNextPackage = createNextPackageTest(root);
  const isStylesheet = (file: string): boolean => extname(file) === ".css";
  return [
    { files: files.filter((file) => !isStylesheet(file) && isInNextPackage(file)), scans: NEXT_SCANS },
    { files: files.filter(isStylesheet), scans: CSS_SCANS },
  ];
}

/**
 * builds a test for whether a file belongs to a Next.js package, reading each package root once
 * @param root the repository root, where the package search stops
 * @returns true for a file whose nearest `package.json` directory holds a `next.config.*`
 */
function createNextPackageTest(root: string): (file: string) => boolean {
  const packages = new Map<string, boolean>();
  return (file) => {
    for (let directory = dirname(file); ; directory = dirname(directory)) {
      if (existsSync(join(directory, "package.json"))) {
        const isCachedNext = packages.get(directory);
        if (isCachedNext !== undefined) return isCachedNext;
        const isNext = NEXT_CONFIGS.some((name) => existsSync(join(directory, name)));
        packages.set(directory, isNext);
        return isNext;
      }
      if (directory === root || directory === dirname(directory)) return false;
    }
  };
}
