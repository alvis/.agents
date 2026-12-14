import { createHash } from "node:crypto";
import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** a stamp lock older than this was left by a stamper that died: a stamp is one read, one write and one rename, which take milliseconds, so ten seconds leaves room for a stalled disk without keeping an approval locked for long */
export const LOCK_STALE_MS = 10_000;

/** the verdict on an approval source */
export type ApprovalCheck =
  | { readonly status: "bound"; readonly note: string }
  | { readonly status: "refused"; readonly reason: string };

/**
 * where the approval hook (`hooks/scripts/approve-plan`) records each approval source it hands the agent
 * @param env the environment, whose TMPDIR the hook shares
 * @param uid the OS user, whose directory the hook owns
 * @returns the records directory
 */
export function approvalRecordDirectory(env: NodeJS.ProcessEnv = process.env, uid: number | undefined = process.getuid?.()): string {
  return join(env.TMPDIR || "/tmp", `essential-plan-approval-${uid ?? 0}`, "records");
}

/**
 * checks that an approval source names a submission the hook recorded, and that the record binds it to this plan. The agent can write any string as a source; only the hook writes a record, before the agent sees the source, in a directory this user owns.
 * @param directory the records directory
 * @param source the source the agent presents
 * @param plan the plan the agent presents as approved
 * @param who the stream and the runtime session presenting it: a record the hook wrote for another session, or one already consumed by another stream, is refused
 * @returns bound with a note on what was proven, or the refusal
 */
export function checkApprovalSource(directory: string, source: string, plan: string, who: { readonly workId: string; readonly session: string }): ApprovalCheck {
  const path = join(directory, `${sha256(source)}.json`);
  const none = `no approval record names source '${source}': the source must be the one the approval hook announced for the user's submission, so a source the agent wrote is refused; nothing was written`;

  try {
    const entry = lstatSync(path);

    if (!entry.isFile() || (process.getuid !== undefined && entry.uid !== process.getuid()) || (entry.mode & 0o022) !== 0) return { status: "refused", reason: `the approval record for '${source}' is not a private regular file this user owns; nothing was written` };
  } catch {
    return { status: "refused", reason: none };
  }

  let record: { readonly source?: unknown; readonly plan_sha256?: unknown; readonly session?: unknown; readonly work_id?: unknown };

  try {
    record = JSON.parse(readFileSync(path, "utf8")) as typeof record;
  } catch {
    return { status: "refused", reason: `the approval record for '${source}' does not parse; nothing was written` };
  }

  if (record.source !== source) return { status: "refused", reason: none };

  if (typeof record.session === "string" && record.session !== "" && record.session !== who.session) return { status: "refused", reason: `the approval record for '${source}' was written for another session; an approval cannot be used from a session the user did not submit it in; nothing was written` };

  if (typeof record.work_id === "string" && record.work_id !== who.workId) return { status: "refused", reason: `the approval record for '${source}' was already consumed by stream ${record.work_id}; one approval approves one stream, so ask the user to approve again; nothing was written` };

  if (record.plan_sha256 === null || record.plan_sha256 === undefined) {
    return { status: "bound", note: "approval source verified; the submission carried no plan text, so the record binds the source but not this plan's content" };
  }

  if (record.plan_sha256 !== sha256(plan) && record.plan_sha256 !== sha256(plan.trim())) {
    return { status: "refused", reason: `the approval record for '${source}' binds a different plan (sha256 ${String(record.plan_sha256).slice(0, 12)}), not this one (${sha256(plan).slice(0, 12)}); send the plan exactly as the user approved it; nothing was written` };
  }

  return { status: "bound", note: "approval source verified against the hook's record and this plan's sha256" };
}

/**
 * stamps an approval record with the stream about to save its plan, before the save runs, so the same approval cannot approve a plan in a second stream even while the first save is in flight. The stamp is compare-and-set: an exclusive sidecar lock serialises stampers across processes, and a record another stream already holds is refused.
 * @param directory the records directory
 * @param source the approval source
 * @param workId the stream that consumes it
 * @returns undefined when the record names the stream, else why it could not be stamped
 */
export function consumeApproval(directory: string, source: string, workId: string): string | undefined {
  const path = join(directory, `${sha256(source)}.json`);
  const lock = `${path}.lock`;
  const busy = claimLock(lock);

  if (busy !== undefined) return busy;

  try {
    const record = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;

    if (record.work_id === workId) return undefined;

    if (record.work_id !== undefined && record.work_id !== null) return `the approval was already consumed by stream ${String(record.work_id)}`;

    const staged = join(directory, `.consumed.${randomBytes(6).toString("hex")}`);

    writeFileSync(staged, `${JSON.stringify({ ...record, work_id: workId })}\n`, { mode: 0o600 });
    renameSync(staged, path);

    return undefined;
  } catch (exception) {
    return (exception as Error).message;
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // the stamp's verdict stands; a lock left behind goes stale and the next stamper claims it
    }
  }
}

/**
 * takes the stamp lock, claiming one a dead stamper left once it is older than `LOCK_STALE_MS`
 * @param lock the lock's path
 * @returns undefined when this stamper holds the lock, else why it could not take it
 */
function claimLock(lock: string): string | undefined {
  const busy = `another stamp of this approval is in progress: ${lock} is held; if no stamp is running, it is claimed once it is ${LOCK_STALE_MS / 1_000} seconds old`;

  if (createLock(lock)) return undefined;

  let held;

  try {
    held = lstatSync(lock);
  } catch {
    // its holder released it between the two calls
    return createLock(lock) ? undefined : busy;
  }

  if (Date.now() - held.mtimeMs <= LOCK_STALE_MS) return busy;

  // a rename moves exactly one file, so of two claimers only one moves the stale lock
  const claimed = `${lock}.stale.${randomBytes(6).toString("hex")}`;

  try {
    renameSync(lock, claimed);
  } catch {
    return busy;
  }

  // another claimer replaced the stale lock between the check and the rename, so the moved file is its live lock: put it back
  if (!stillStale(held, lstatSync(claimed), Date.now())) {
    try {
      linkSync(claimed, lock);
    } catch {
      // a third stamper already holds a new lock
    }

    unlinkSync(claimed);

    return busy;
  }

  unlinkSync(claimed);

  return createLock(lock) ? undefined : busy;
}

/**
 * creates the stamp lock exclusively
 * @param lock the lock's path
 * @returns whether this call created it
 */
function createLock(lock: string): boolean {
  try {
    // `wx` is O_CREAT|O_EXCL: of two stampers, exactly one creates the lock
    writeFileSync(lock, `${process.pid}\n`, { mode: 0o600, flag: "wx" });

    return true;
  } catch {
    return false;
  }
}

/**
 * hashes text
 * @param text the text
 * @returns its SHA-256 as hex
 */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * whether the lock a claimer moved aside is the stale one it inspected: the same inode alone is not proof, since a released lock's inode can be reused by a fresh one, so its own modification time must still be stale
 * @param held the lock as inspected before the rename
 * @param held.ino its inode
 * @param moved the moved file as it is now
 * @param moved.ino its inode
 * @param moved.mtimeMs its modification time
 * @param now the clock, in milliseconds
 * @returns true when the moved file is the stale lock
 */
export function stillStale(held: { readonly ino: number }, moved: { readonly ino: number; readonly mtimeMs: number }, now: number): boolean {
  return moved.ino === held.ino && now - moved.mtimeMs > LOCK_STALE_MS;
}
