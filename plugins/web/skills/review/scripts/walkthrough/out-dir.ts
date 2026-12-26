import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** markers whose presence makes a directory the root of a working tree */
const WORKING_TREE_MARKERS = [".git", ".jj"] as const;

/** raised when a recording destination sits inside a git or jj working tree */
export class TrackedOutputError extends Error {
  readonly root: string;

  constructor(path: string, root: string) {
    super(
      `refusing to write recordings inside the working tree at ${root}: ${path}; videos stay out of version control, so choose a directory such as /tmp`,
    );
    this.name = "TrackedOutputError";
    this.root = root;
  }
}

/**
 * finds the nearest enclosing git or jj working tree of a path that may not
 * exist yet
 * @param path destination path, absolute or relative to the working directory
 * @returns the working-tree root, or null when the path is outside every tree
 */
export function findWorkingTree(path: string): string | null {
  const directory = resolve(path);
  if (WORKING_TREE_MARKERS.some((marker) => existsSync(join(directory, marker))))
    return directory;
  const parent = dirname(directory);

  return parent === directory ? null : findWorkingTree(parent);
}

/**
 * refuses a recording destination inside a git or jj working tree, also when a
 * symbolic link leads there
 * @param path destination directory or file
 */
export function assertOutsideWorkingTree(path: string): void {
  const root = findWorkingTree(followLinks(resolve(path)));
  if (root !== null) throw new TrackedOutputError(resolve(path), root);
}

// the end of the path may not exist yet, so only the part that does is resolved
function followLinks(path: string): string {
  return existsSync(path)
    ? realpathSync(path)
    : join(followLinks(dirname(path)), basename(path));
}
