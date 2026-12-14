import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
 * @returns bound with a note on what was proven, or the refusal
 */
export function checkApprovalSource(directory: string, source: string, plan: string): ApprovalCheck {
  const path = join(directory, `${sha256(source)}.json`);
  const none = `no approval record names source '${source}': the source must be the one the approval hook announced for the user's submission, so a source the agent wrote is refused; nothing was written`;

  try {
    const entry = lstatSync(path);

    if (!entry.isFile() || (process.getuid !== undefined && entry.uid !== process.getuid()) || (entry.mode & 0o022) !== 0) return { status: "refused", reason: `the approval record for '${source}' is not a private regular file this user owns; nothing was written` };
  } catch {
    return { status: "refused", reason: none };
  }

  let record: { readonly source?: unknown; readonly plan_sha256?: unknown };

  try {
    record = JSON.parse(readFileSync(path, "utf8")) as typeof record;
  } catch {
    return { status: "refused", reason: `the approval record for '${source}' does not parse; nothing was written` };
  }

  if (record.source !== source) return { status: "refused", reason: none };

  if (record.plan_sha256 === null || record.plan_sha256 === undefined) {
    return { status: "bound", note: "approval source verified; the submission carried no plan text, so the record binds the source but not this plan's content" };
  }

  if (record.plan_sha256 !== sha256(plan) && record.plan_sha256 !== sha256(plan.trim())) {
    return { status: "refused", reason: `the approval record for '${source}' binds a different plan (sha256 ${String(record.plan_sha256).slice(0, 12)}), not this one (${sha256(plan).slice(0, 12)}); send the plan exactly as the user approved it; nothing was written` };
  }

  return { status: "bound", note: "approval source verified against the hook's record and this plan's sha256" };
}

/**
 * hashes text
 * @param text the text
 * @returns its SHA-256 as hex
 */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
