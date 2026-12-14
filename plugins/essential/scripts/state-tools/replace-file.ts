/**
 * the one TypeScript writer that replaces a state-root file atomically, shared by the lease and agent memory;
 * `essential:scripts/replace-file.sh` is its shell twin for `state-write` and `state-lease`
 * @module
 */

import { randomBytes } from "node:crypto";
import { copyFileSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** how {@link replaceFile} writes */
export interface ReplaceOptions {
  /** the permission bits of the written file; default the process umask's */
  readonly mode?: number;
  /** runs once the temporary file is written, immediately before it replaces the target, and again before the copy a WebDAV volume needs; false leaves the target as it is */
  readonly unchanged?: () => boolean;
}

/**
 * replaces a file with new text through a temporary file in the same directory: rename first, which is atomic; a network volume that refuses to rename over an existing file gets the text written over the target instead, restored from a backup when that fails. The target is never moved aside, so a reader never finds it missing, and the temporary file never outlives the call.
 * @param target absolute path of the file to replace or create
 * @param text its new content
 * @param options the mode, and the check that the target still holds what the caller read
 * @returns false when `unchanged` refused the replace, else true
 * @throws {Error} when a write fails, `unchanged` throws, or the fallback finds a symbolic link at the target
 */
export function replaceFile(target: string, text: string, options: ReplaceOptions = {}): boolean {
  const folder = dirname(target);
  const name = basename(target);
  const temp = join(folder, `.${name}.${randomBytes(6).toString("hex")}`);
  const mode = options.mode === undefined ? {} : { mode: options.mode };

  try {
    writeFileSync(temp, text, { ...mode, flag: "wx" });

    if (options.unchanged?.() === false) return false;

    try {
      renameSync(temp, target);

      return true;
    } catch {
      // fall through to the copy a WebDAV volume needs
    }

    // the copy writes through whatever the target is, so a link swapped in or a change since the check refuses it
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true) throw new Error(`${target} is a symbolic link; nothing is written through it`);

    if (options.unchanged?.() === false) return false;

    overwrite(target, readFileSync(temp, "utf8"), mode, join(folder, `.${name}.backup.${randomBytes(6).toString("hex")}`));

    return true;
  } finally {
    // a renamed temporary file is gone already
    rmSync(temp, { force: true });
  }
}

/**
 * writes text over an existing file in place, restoring its bytes from a backup when the write fails
 * @param target absolute path of the file
 * @param text its new content
 * @param mode the permission bits, if any
 * @param backup absolute path the old bytes are kept at until the write lands
 */
function overwrite(target: string, text: string, mode: { readonly mode?: number }, backup: string): void {
  let backedUp = true;

  try {
    copyFileSync(target, backup);
  } catch {
    // no target to back up, so none to restore
    backedUp = false;
  }

  try {
    writeFileSync(target, text, mode);
  } catch (exception) {
    if (backedUp) copyFileSync(backup, target);

    throw exception;
  } finally {
    rmSync(backup, { force: true });
  }
}
