import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { ActionLogger } from "../../../../scripts/audit-cli/audit_cli/action_log";
import { BrowserDriver } from "../../../../scripts/audit-cli/audit_cli/drive/browser";
import {
  arrayOf,
  asRecord,
  batchResults,
  diagnosticsBatch,
  interpretDiagnostics,
} from "./diagnostics";
import { probeDuration } from "./media";
import {
  clearBrowserCache,
  devToolsHost,
  spawnNetworkHold,
} from "./network-conditions";
import { assertOutsideWorkingTree } from "./out-dir";
import { REDACTED, redactCommand, redactEvent, redactUrl, WITHHELD } from "./redaction";
import { readVisit, VISIT_FILES, videoOffset, writeVisit } from "./visit";
import { nextChoice, randomSeed } from "./wander";

import type { BrowserDriverError } from "../../../../scripts/audit-cli/audit_cli/drive/browser";
import type { DiagnosticEvent } from "./diagnostics";
import type { NetworkProfile, Viewport, VisitRecord } from "./visit";

/** conditions and identity of a visit to start */
export interface StartParams {
  readonly name: string;
  readonly out: string;
  readonly url: string;
  readonly device: string | null;
  readonly viewport: Viewport | null;
  readonly seed: number | null;
  readonly network: NetworkProfile;
  readonly cold: boolean;
  readonly cdp: string | null;
  /** the address carries a token, so only its scheme and host enter the evidence */
  readonly redact: boolean;
}

/** an agent-browser command name followed by its arguments */
export type PageCommand = readonly [string, ...string[]];

/** one agent-browser command to run and log inside a visit */
export interface ActParams {
  readonly visitDir: string;
  readonly command: PageCommand;
  readonly redact: boolean;
  /** also screenshot the settled screen and return its path as `look` */
  readonly look?: boolean;
}

/** what an action returned to the caller */
export type ActOutcome = { readonly output: unknown } & (
  | { readonly ok: true; readonly error: null }
  | { readonly ok: false; readonly error: string }
);

interface LogLine {
  readonly event: string;
  readonly fields: DiagnosticEvent["fields"];
}

interface ScrollPosition {
  readonly x: number;
  readonly y: number;
}

// a slow-network load can take a minute; the audit driver's 30 s default cannot
const DRIVER_TIMEOUT_SECONDS = 120;
// how long an action waits for a navigation it started to finish loading
const LOAD_WAIT_MS = 5000;
const POINTING_COMMANDS = new Set(["click", "dblclick", "tap"]);
const SCROLL_COMMANDS = new Set(["scroll", "scrollintoview", "swipe"]);
const SCROLL_POSITION_EXPRESSION = "({ x: scrollX, y: scrollY })";
// a scroll has settled once its position holds across two 100 ms samples, or
// after three seconds of motion
const SCROLL_SETTLE_EXPRESSION = `new Promise((done) => {
  const deadline = performance.now() + 3000;
  let last = [scrollX, scrollY];
  let still = 0;
  const sample = () => {
    const now = [scrollX, scrollY];
    still = now[0] === last[0] && now[1] === last[1] ? still + 1 : 0;
    last = now;
    if (still >= 2 || performance.now() > deadline)
      return done({ x: scrollX, y: scrollY, settled_at: performance.timeOrigin + performance.now() });
    setTimeout(sample, 100);
  };
  setTimeout(sample, 100);
})`;

/**
 * creates the visit directory, applies its conditions, starts the recording,
 * and opens the URL as the first logged action. without an attached browser the
 * visit gets one of its own, so it starts with no cookies or storage and
 * parallel visits cannot drive each other's page. a visit that cannot start
 * leaves nothing running and its name free
 * @param params visit identity and conditions
 * @returns the visit directory
 */
export async function startVisit(params: StartParams): Promise<string> {
  const visitDir = resolve(params.out, params.name);
  assertOutsideWorkingTree(visitDir);
  if (existsSync(visitDir)) throw new Error(`visit already exists: ${visitDir}`);
  mkdirSync(dirname(visitDir), { recursive: true });
  // not recursive, so of two starts with one name the second fails here
  mkdirSync(visitDir);
  // agent-browser shuts an abandoned session down after an idle hour
  const session = params.cdp === null ? `walk-${randomUUID()}` : null;
  const url = params.redact ? redactUrl(params.url) : params.url;
  useSession(session);
  const driver = createDriver(params.cdp);

  let networkHoldPid: number | null = null;
  try {
    if (params.cdp !== null) driver.navigate(params.url);
    const forcedScale =
      params.device === null ? null : emulateDevice(driver, params.device);
    if (params.viewport !== null)
      driver.resize(params.viewport.width, params.viewport.height);
    driver._run_batch([
      ["console", "--clear"],
      ["errors", "--clear"],
      ["network", "requests", "--clear"],
    ]);
    networkHoldPid = await applyNetworkConditions(driver, params, visitDir);

    driver._run_batch([
      ["record", "start", join(visitDir, VISIT_FILES.video), "--cursor"],
    ]);
    const seed = params.seed ?? randomSeed();
    const record: VisitRecord = {
      name: params.name,
      url,
      device: params.device,
      viewport: params.viewport,
      seed,
      network: params.network,
      cold: params.cold,
      cdp: params.cdp,
      session,
      redacted_input: params.redact,
      forced_scale_factor: forcedScale,
      started_at: new Date().toISOString(),
      recording_started_at_ms: Date.now(),
      prng_state: seed,
      picks: 0,
      network_hold_pid: networkHoldPid,
      stopped_at: null,
      video_duration: null,
    };
    writeVisit(visitDir, record);
    new ActionLogger(join(visitDir, VISIT_FILES.log)).log("start", {
      offset: 0,
      name: record.name,
      url: record.url,
      device: record.device,
      viewport: record.viewport,
      seed: record.seed,
      network: record.network,
      cold: record.cold,
      attached: record.cdp !== null,
      session: record.session,
      forced_scale_factor: record.forced_scale_factor,
    });
    const opened = actInVisit({ visitDir, command: ["open", params.url], redact: params.redact });
    if (!opened.ok) throw new Error(`cannot open ${url}: ${opened.error}`);
  } catch (exception) {
    releaseNetworkHold(networkHoldPid);
    // the setup failure is the one to report, even when cleaning up fails too
    runCommand(driver, ["record", "stop"]);
    if (session !== null) runCommand(driver, ["close"]);
    rmSync(visitDir, { recursive: true, force: true });
    throw exception;
  }

  return visitDir;
}

/**
 * runs one agent-browser command, then logs it with what the page reported
 * since the previous action, in time order
 * @param params visit, command, whether to redact its argument values, and
 * whether to screenshot the settled screen
 * @returns the command's result payload or error, plus the screenshot path
 */
export function actInVisit(params: ActParams): ActOutcome {
  const record = readVisit(params.visitDir);
  if (record.stopped_at !== null)
    throw new Error(`visit already stopped: ${params.visitDir}; start a new one`);
  const redacted = params.redact || record.redacted_input;
  // recorded before the value is typed, so no failure can leave it forgotten
  if (redacted && !record.redacted_input)
    writeVisit(params.visitDir, { ...record, redacted_input: true });
  useSession(record.session);
  const driver = createDriver(record.cdp);
  const logger = new ActionLogger(join(resolve(params.visitDir), VISIT_FILES.log));
  const { command } = params;
  const scroll = isScroll(command);
  const before = scroll ? readScrollPosition(driver) : null;
  const [name, target] = command;
  if (POINTING_COMMANDS.has(name) && target !== undefined) markTarget(driver, target);

  const startedAt = Date.now();
  const outcome = runCommand(driver, command);
  const endedAt = Date.now();
  const settled = outcome.ok && scroll ? settleScroll(driver, record) : null;
  const diagnostics = collectDiagnostics(driver, record);

  const act: LogLine = {
    event: "act",
    fields: {
      offset: videoOffset(record, startedAt),
      end_offset: videoOffset(record, endedAt),
      command: params.redact ? redactCommand(command) : command,
      redacted: params.redact || undefined,
      outcome: outcome.ok ? "ok" : "failed",
      error: outcome.error !== null && redacted ? WITHHELD : outcome.error,
      ...diagnosticCounts(diagnostics),
    },
  };
  const lines = [
    act,
    ...(settled === null ? [] : [settled.line]),
    ...(Array.isArray(diagnostics)
      ? diagnostics.map((line) => (redacted ? redactEvent(line) : line))
      : [redacted ? { ...diagnostics, fields: { ...diagnostics.fields, error: WITHHELD } } : diagnostics]),
  ].toSorted((left, right) => left.fields.offset - right.fields.offset);
  for (const { event, fields } of lines) logger.log(event, fields);

  const result: ActOutcome =
    settled === null
      ? outcome
      : {
        ...outcome,
        output: {
          ...asRecord(outcome.output),
          scrolled:
            before === null ||
            before.x !== settled.position.x ||
            before.y !== settled.position.y,
          x: settled.position.x,
          y: settled.position.y,
        },
      };

  return params.look === true ? withLook(driver, params.visitDir, result) : result;
}

/**
 * screenshots the settled screen into the visit's looks directory so the
 * reviewer sees the result of an action without spending another call
 * @param driver browser driver bound to the visit's session
 * @param visitDir directory created by `start`
 * @param result the action's outcome
 * @returns the outcome with the screenshot path as `look`, or `look_error`
 */
function withLook(
  driver: BrowserDriver,
  visitDir: string,
  result: ActOutcome,
): ActOutcome {
  const dir = join(resolve(visitDir), VISIT_FILES.looks);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `look-${String(readdirSync(dir).length + 1).padStart(3, "0")}.png`);
  const shot = runCommand(driver, ["screenshot", path]);
  const base = typeof result.output === "object" && result.output !== null ? result.output : { result: result.output };

  return {
    ...result,
    output: shot.ok ? { ...base, look: path } : { ...base, look_error: shot.error },
  };
}

/**
 * draws the next seeded choice for unscripted wandering and persists the
 * generator position so a replay with the same seed makes the same choices
 * @param visitDir directory created by `start`
 * @param among number of options
 * @returns the choice in [0, among)
 */
export function pickInVisit(visitDir: string, among: number): number {
  const record = readVisit(visitDir);
  const { choice, state } = nextChoice(record.prng_state, among);
  writeVisit(visitDir, { ...record, prng_state: state, picks: record.picks + 1 });
  new ActionLogger(join(resolve(visitDir), VISIT_FILES.log)).log("pick", {
    offset: videoOffset(record, Date.now()),
    among,
    choice,
    sequence: record.picks + 1,
  });

  return choice;
}

/**
 * stops the recording and any network emulation, records the video duration,
 * and closes the browser when the visit owns it. all of that happens even when
 * the recording fails to stop, which is then reported. stopping a stopped
 * visit only closes its browser again, in case that failed the first time
 * @param visitDir directory created by `start`
 * @returns the final visit record
 */
export function stopVisit(visitDir: string): VisitRecord {
  const record = readVisit(visitDir);
  useSession(record.session);
  const driver = createDriver(record.cdp);
  if (record.stopped_at !== null) {
    closeBrowser(driver, record);

    return record;
  }
  const recording = runCommand(driver, ["record", "stop"]);
  const stoppedAt = Date.now();
  releaseNetworkHold(record.network_hold_pid);
  const videoDuration = readDuration(join(resolve(visitDir), VISIT_FILES.video));
  const stopped: VisitRecord = {
    ...record,
    // a hosted browser's address can carry a token, and nothing reconnects now
    cdp: record.cdp === null ? null : REDACTED,
    network_hold_pid: null,
    stopped_at: new Date(stoppedAt).toISOString(),
    video_duration: videoDuration,
  };
  writeVisit(visitDir, stopped);
  new ActionLogger(join(resolve(visitDir), VISIT_FILES.log)).log("stop", {
    offset: videoOffset(record, stoppedAt),
    video_duration: videoDuration,
  });
  closeBrowser(driver, record);
  if (!recording.ok)
    throw new Error(`the recording did not stop cleanly, so walk this visit again: ${recording.error}`);

  return stopped;
}

function closeBrowser(driver: BrowserDriver, record: VisitRecord): void {
  if (record.session === null) return;
  const closed = runCommand(driver, ["close"]);
  if (!closed.ok)
    throw new Error(`the visit has ended, but its browser did not close, so stop it again: ${closed.error}`);
}

function releaseNetworkHold(pid: number | null): void {
  if (pid === null) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // the holder already exited with its browser
  }
}

/**
 * emulates a device and, when its pixel ratio is not 1, relaunches the
 * browser at that scale: agent-browser records an emulated-scale page through
 * screenshots, and in that mode every tap after a navigation lands at
 * 1/pixel-ratio of its target; at a matching launch scale it records through
 * the screencast and taps land
 * @param driver driver bound to the visit's session
 * @param device agent-browser device name
 * @returns the forced launch scale, or null when none was needed
 */
function emulateDevice(driver: BrowserDriver, device: string): number | null {
  driver._run_batch([["set", "device", device]]);
  const ratio = resultOf(driver, [["eval", "devicePixelRatio"]]);
  if (typeof ratio !== "number" || ratio === 1) return null;
  process.env.AGENT_BROWSER_ARGS = [
    process.env.AGENT_BROWSER_ARGS,
    `--force-device-scale-factor=${ratio}`,
  ]
    .filter(Boolean)
    .join("\n");
  driver._run_batch([["set", "device", device]]);

  return ratio;
}

async function applyNetworkConditions(
  driver: BrowserDriver,
  params: StartParams,
  visitDir: string,
): Promise<number | null> {
  if (!params.cold && params.network !== "slow") return null;
  const cdpUrl = params.cdp ?? asRecord(resultOf(driver, [["get", "cdp-url"]])).cdpUrl;
  if (typeof cdpUrl !== "string")
    throw new Error("the browser reported no DevTools address, which --cold and --network slow need");
  const host = devToolsHost(cdpUrl);
  const { tabs } = asRecord(resultOf(driver, [["tab", "list"]]));
  const { targetId: activeId } = asRecord(arrayOf(tabs).find((tab) => tab.active === true));
  const targetId = typeof activeId === "string" ? activeId : null;

  if (params.cold) await clearBrowserCache(host, targetId);

  return params.network === "slow"
    ? await spawnNetworkHold(host, targetId, join(visitDir, "network-hold.json"))
    : null;
}

function runCommand(driver: BrowserDriver, command: PageCommand): ActOutcome {
  try {
    const { stdout } = driver._run_batch([command]);

    return { ok: true, output: batchResults(stdout)[0] ?? null, error: null };
  } catch (exception) {
    return { ok: false, output: null, error: (exception as BrowserDriverError).message };
  }
}

// a target that cannot be measured is left for the action itself to report
function markTarget(driver: BrowserDriver, target: string): void {
  const box = asRecord(runCommand(driver, ["get", "box", target]).output);
  const [x, y, width, height] = [box.x, box.y, box.width, box.height].map(Number);
  if ([x, y, width, height].every(Number.isFinite))
    runCommand(driver, [
      "eval",
      `window.__walkthroughTapMarker?.mark(${Number(x) + Number(width) / 2}, ${Number(y) + Number(height) / 2})`,
    ]);
}

function readScrollPosition(driver: BrowserDriver): ScrollPosition | null {
  const position = asRecord(resultOf(driver, [["eval", SCROLL_POSITION_EXPRESSION]]));

  return typeof position.x === "number" && typeof position.y === "number"
    ? { x: position.x, y: position.y }
    : null;
}

function settleScroll(
  driver: BrowserDriver,
  record: VisitRecord,
): { readonly line: LogLine; readonly position: ScrollPosition } {
  const settled = asRecord(resultOf(driver, [["eval", SCROLL_SETTLE_EXPRESSION]]));
  const settledAt =
    typeof settled.settled_at === "number" ? settled.settled_at : Date.now();
  const position = {
    x: typeof settled.x === "number" ? settled.x : 0,
    y: typeof settled.y === "number" ? settled.y : 0,
  };

  return {
    position,
    line: {
      event: "scroll_settled",
      fields: { offset: videoOffset(record, settledAt), scroll_x: position.x, scroll_y: position.y },
    },
  };
}

function collectDiagnostics(
  driver: BrowserDriver,
  record: VisitRecord,
): DiagnosticEvent[] | LogLine {
  try {
    driver.wait_for_fn('document.readyState === "complete"', {
      timeout_ms: LOAD_WAIT_MS,
    });
    const collectedAt = Date.now();
    const { stdout } = driver._run_batch(diagnosticsBatch());

    return interpretDiagnostics(stdout, record, collectedAt);
  } catch (exception) {
    return {
      event: "collect_failed",
      fields: {
        offset: videoOffset(record, Date.now()),
        error: (exception as BrowserDriverError).message,
      },
    };
  }
}

// explicit zeros tell "none happened" apart from "not captured", which leaves
// the counts out and logs collect_failed instead
function diagnosticCounts(
  diagnostics: DiagnosticEvent[] | LogLine,
): Readonly<Record<string, number>> {
  if (!Array.isArray(diagnostics)) return {};
  const count = (event: DiagnosticEvent["event"]): number =>
    diagnostics.filter((line) => line.event === event).length;

  return {
    console_errors: count("console_error"),
    failed_requests: count("request_failed"),
    layout_shifts: count("layout_shift"),
  };
}

function resultOf(driver: BrowserDriver, commands: readonly string[][]): unknown {
  return batchResults(driver._run_batch(commands).stdout)[0];
}

// without ffprobe, or a readable video, the duration is found again when the frames are cut
function readDuration(video: string): number | null {
  try {
    return probeDuration(video);
  } catch {
    return null;
  }
}

function isScroll(command: PageCommand): boolean {
  return (
    SCROLL_COMMANDS.has(command[0]) ||
    (command[0] === "mouse" && command[1] === "wheel")
  );
}

function createDriver(cdp: string | null): BrowserDriver {
  return new BrowserDriver({
    cdp_url: cdp ?? undefined,
    timeout: DRIVER_TIMEOUT_SECONDS,
  });
}

function useSession(session: string | null): void {
  // BrowserDriver takes no session option; agent-browser reads this variable
  if (session !== null) process.env.AGENT_BROWSER_SESSION = session;
}
