/**
 * bounded read-only subprocess runs shared by the coding plugin's PreToolUse
 * guards; kept apart from guard.ts, which stays free of runtime imports
 */

import { spawnSync } from "node:child_process";

/** how one bounded read runs */
export interface ReadOptions {
  /** the directory the command runs in, or undefined for the guard's own */
  readonly cwd?: string;
  /** how long the command may run before it counts as unreadable */
  readonly timeoutMs: number;
  /** the command as a refusal names it, such as `gh pr view` */
  readonly label: string;
  /** why a timed-out read failed, when the default "no answer within N seconds" would mislead */
  readonly timeoutReason?: string;
}

/**
 * runs a read-only command and returns what it prints, so a guard can refuse whatever it cannot read
 * @param program the executable
 * @param args its arguments
 * @param options where it runs, how long it may take, and how a failure names it
 * @returns the command's standard output
 * @throws {Error} with the reason when the command cannot start, times out, or exits nonzero; a nonzero exit's message is its trimmed standard error, and a timeout first kills the command's whole process group
 */
export function readCommand(program: string, args: readonly string[], options: ReadOptions): string {
  const { cwd, timeoutMs, label } = options;
  const timeoutReason = options.timeoutReason ?? `gave no answer within ${timeoutMs / 1000} seconds`;
  if (timeoutMs <= 0) throw new Error(`${label} ${timeoutReason}`);
  // its own process group, so a timeout also ends what it started, such as the `gh` a drop-in runs
  const result = spawnSync(program, args, { cwd, encoding: "utf8", timeout: timeoutMs, detached: true });
  if (result.error !== undefined) {
    const timedOut = (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    if (timedOut) killGroup(result.pid);
    throw new Error(timedOut ? `${label} ${timeoutReason}` : result.error.message);
  }
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${label} exited ${result.status}`);
  return result.stdout;
}

/**
 * ends every process left in a timed-out read's group, since the timeout's own signal reaches only the group's leader
 * @param pid the read's process id, which leads its group
 */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // the group already ended
  }
}
