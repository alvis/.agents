/**
 * the one writer that replaces a state-root file, shared by the state writer, the lease, and agent memory
 * @module
 */

import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

/** how {@link replaceFile} writes */
export interface ReplaceOptions {
  /** the permission bits of the written file; default the process umask's */
  readonly mode?: number;
  /** runs immediately before the target is replaced, and again before it is written in place after a refused rename; false leaves the target as it is */
  readonly unchanged?: () => boolean;
}

/** what a volume that cannot rename over an existing file answers, as macOS WebDAV does; a local disk never answers a regular file's rename with one of these */
const RENAME_REFUSALS: ReadonlySet<string | undefined> = new Set(["EINVAL", "EEXIST", "ENOTSUP"]);

/** devices that refused to rename over an existing file, whose files are written in place at once: staging a copy there only to have its rename refused costs a dozen network requests per file */
const refusingDevices = new Set<number>();

/**
 * replaces a file with new content through a temporary file in the same directory: rename first, which is atomic; a network volume that refuses to rename over an existing file gets the content written over the target instead, restored from a backup when that fails. The target is never moved aside, so a reader never finds it missing, and the temporary file never outlives the call.
 * @param target absolute path of the file to replace or create
 * @param content its new content
 * @param options the mode, and the check that the target still holds what the caller read
 * @returns false when `unchanged` refused the replace, else true
 * @throws {Error} when the file system refuses the write, or the target is a symbolic link on a volume that needs it written in place
 */
export function replaceFile(target: string, content: string | Uint8Array, options: ReplaceOptions = {}): boolean {
  const device = lstatSync(target, { throwIfNoEntry: false })?.dev;

  if (device !== undefined && refusingDevices.has(device)) return overwrite(target, content, options);

  const temp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString("hex")}`);

  try {
    writeFileSync(temp, content, { ...modeOf(options), flag: "wx" });

    if (options.unchanged?.() === false) return false;

    try {
      renameSync(temp, target);

      return true;
    } catch (exception) {
      if (device !== undefined && RENAME_REFUSALS.has((exception as NodeJS.ErrnoException).code)) refusingDevices.add(device);
    }
  } finally {
    // a renamed temporary file is gone already
    rmSync(temp, { force: true });
  }

  return overwrite(target, content, options);
}

/**
 * writes content over a file in place, restoring its bytes when the write fails. The backup is kept on the local disk: it is there to outlive this process, and a second copy on the network volume would share the fault that failed the write.
 * @param target absolute path of the file
 * @param content its new content
 * @param options the mode, and the check that the target still holds what the caller read
 * @returns false when `unchanged` refused the write, else true
 * @throws {Error} when the target is a symbolic link, or the write fails; the message names the backup when the old bytes could not be put back
 */
function overwrite(target: string, content: string | Uint8Array, options: ReplaceOptions): boolean {
  // this writes through whatever the target is, so a link swapped in or a change since the last look refuses it
  if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true) throw new Error(`${target} is a symbolic link; nothing is written through it`);

  if (options.unchanged?.() === false) return false;

  const previous = readPrevious(target);
  const backup = join(tmpdir(), `${basename(target)}.backup.${randomBytes(6).toString("hex")}`);
  let restored = true;

  if (previous !== undefined) writeFileSync(backup, previous, { mode: 0o600, flag: "wx" });

  try {
    writeFileSync(target, content, modeOf(options));

    return true;
  } catch (exception) {
    if (previous === undefined) throw exception;

    try {
      writeFileSync(target, previous);
    } catch {
      restored = false;

      throw new Error(`${(exception as Error).message}; ${target} may be cut off, and its previous bytes are kept at ${backup}`, { cause: exception });
    }

    throw exception;
  } finally {
    if (restored) rmSync(backup, { force: true });
  }
}

/**
 * reads the bytes a write in place is about to replace
 * @param target absolute path of the file
 * @returns its bytes, or undefined when there is no file to back up
 * @throws {Error} when it exists and cannot be read, so it is never replaced without a backup
 */
function readPrevious(target: string): Buffer | undefined {
  try {
    return readFileSync(target);
  } catch (exception) {
    if ((exception as NodeJS.ErrnoException).code === "ENOENT") return undefined;

    throw exception;
  }
}

/**
 * words the mode as a write option
 * @param options the caller's options
 * @returns the option, empty for the umask's default
 */
function modeOf(options: ReplaceOptions): { readonly mode?: number } {
  return options.mode === undefined ? {} : { mode: options.mode };
}
