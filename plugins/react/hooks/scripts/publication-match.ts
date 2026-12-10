/**
 * selects the changed JSX files React's standards govern for the pull-request publication reminder, which the
 * Coding plugin's `hooks/scripts/publication-reminder.ts` loads
 */

import { extname } from "node:path";

import type { StandardsGroup } from "../../../coding/hooks/scripts/publication-reminder.ts";

const EXTENSIONS = [".tsx", ".jsx"];
const SCANS = [
  "standards/components/scan.md",
  "standards/accessibility/scan.md",
  "standards/hooks/scan.md",
  "standards/project-structure/scan.md",
  "standards/storybook/scan.md",
];

/**
 * groups the changed `.tsx` and `.jsx` files under the React scans
 * @param files absolute paths of the changed files
 * @returns the JSX file group, empty when the change touches no JSX file
 */
export function match(files: readonly string[]): readonly StandardsGroup[] {
  return [{ files: files.filter((file) => EXTENSIONS.includes(extname(file))), scans: SCANS }];
}
