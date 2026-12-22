import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { readGrokPlugins, readGrokRegistryPlugins } from "./grok.ts";

/** payload token of Essential's own registration that delivers every plugin's context before a tool call */
export const SHARED_DELIVERY = "SHARED";

/** payload token of Essential's own registrations on the events that only Grok's delivery needs */
export const GROK_DELIVERY = "GROK";

/** argument with which a plugin's registration leaves its context on tool calls to {@link SHARED_DELIVERY} */
export const ENROLLMENT_ARGUMENT = "--enroll";

/**
 * age behind the session's newest enrollment at which a plugin no longer counts as loaded
 *
 * Every loaded plugin renews on the same prompt, so one left behind was disabled, or updated to another root. The hooks
 * of one prompt start together and Claude Code stops each after 30 seconds, which a minute covers.
 */
const ENROLLMENT_LAPSE_MS = 60_000;

/**
 * time after the newest enrollment during which no plugin counts as left behind
 *
 * A background agent can call a tool while a prompt's hooks are still renewing one by one, which takes well under a
 * second; the prompted agent's own first call waits for a model reply.
 */
const ENROLLMENT_SETTLE_MS = 2_000;

type Audience = "main" | "subagent";
type JsonRecord = Record<string, unknown>;
type ReceiptIdentity = readonly unknown[];
type DeliveryScope = readonly [string, Audience, readonly string[]];

interface DomainPlugin {
  readonly name: string;
  readonly path: string;
  readonly enabled?: boolean;
}

interface DeliveryDomain {
  readonly policy: string;
  readonly files: Readonly<Record<string, string>>;
}

type DeliveryDomains = Record<string, DeliveryDomain>;

/** one hook event as Claude Code or Codex described it */
interface HookCall {
  readonly harness: "claude" | "codex";
  readonly event: string;
  readonly input: JsonRecord;
  readonly session: string | undefined;
  readonly actor: string | undefined;
  readonly audience: Audience;
  readonly cwd: string;
}

/** inputs for resolving the domain instructions not yet delivered to an agent */
export interface DomainContextParams {
  /** enabled plugin roots and their plugin-local routing policies */
  readonly plugins: readonly DomainPlugin[];
  /** main-agent or subagent payload boundary */
  readonly audience: Audience;
  /** repository identity that binds delivery receipts */
  readonly cwd: string;
  /** deterministic request, operation, and repository evidence */
  readonly evidence?: JsonRecord;
  /** previous delivery receipt for the current plugin set */
  readonly receipt?: string;
  /** whether to discard prior delivery state for startup or a cleared session */
  readonly reset?: boolean;
  /** whether to re-emit all active context despite prior delivery identities */
  readonly reconstruct?: boolean;
  /** payload names selected for a per-plugin hook invocation */
  readonly payloadNames?: readonly string[];
  /** whether to deliver without waiting for evidence that matches a plugin's policy */
  readonly isUnconditional?: boolean;
}

/** incremental domain instructions and the receipt that identifies their state */
export interface DomainContextResult {
  /** newly applicable instructional context */
  readonly context: string;
  /** receipt for the exact scope, policies, and payload content now delivered */
  readonly receipt: string;
  /** plugin roots included in the resolved delivery state */
  readonly activeRoots: readonly string[];
}

/**
 * resolves incremental domain context against a caller-carried delivery receipt
 * @param params request evidence and delivery identity
 * @returns incremental context and updated receipt
 */
export function resolveDomainContext(
  params: DomainContextParams,
): DomainContextResult {
  const { audience, evidence = {}, receipt, reset = false } = params;
  if (audience !== "main" && audience !== "subagent")
    throw new Error("invalid context audience");
  const plugins = params.plugins
    .filter((plugin) => plugin.enabled !== false)
    .sort(
      (left, right) =>
        Number(right.name === "essential") -
          Number(left.name === "essential") ||
        left.path.localeCompare(right.path),
    );
  for (const plugin of plugins) {
    if (!isAbsolute(plugin.path))
      throw new Error(`enabled plugin root must be absolute: ${plugin.path}`);
    if (!statSync(plugin.path).isDirectory())
      throw new Error(`enabled plugin root is not a directory: ${plugin.path}`);
  }
  const scope: DeliveryScope = [
    realpathSync(params.cwd),
    audience,
    plugins.map((plugin) => realpathSync(plugin.path)),
  ];
  const previous = reset ? {} : readDeliveryReceipt(receipt, scope);
  const domains: DeliveryDomains = {};
  const context: string[] = [];
  const payloadNames = params.payloadNames ?? [
    "ALLAGENT",
    audience === "main" ? "MAINAGENT" : "SUBAGENT",
  ];
  for (const plugin of plugins) {
    const policyPath = join(plugin.path, "hooks", "context.json");
    const policyText = existsSync(policyPath)
      ? readFileSync(policyPath, "utf8")
      : undefined;
    const policy =
      policyText === undefined
        ? undefined
        : requireRecord(JSON.parse(policyText), "invalid domain policy");
    const policyHash = hashContext(policyText ?? "universal");
    const prior: DeliveryDomain | undefined = previous[plugin.path];
    if (
      policy &&
      !prior &&
      !params.isUnconditional &&
      !matchesDomain(policy, evidence)
    )
      continue;
    const files: Record<string, string> = { ...prior?.files };
    for (const name of payloadNames) {
      if (!["ALLAGENT", "MAINAGENT", "SUBAGENT"].includes(name))
        throw new Error("invalid context payload");
      if (name === "MAINAGENT" && audience !== "main") continue;
      if (name === "SUBAGENT" && audience !== "subagent") continue;
      const path = join(plugin.path, "hooks", `${name}.md`);
      if (lstatSync(path, { throwIfNoEntry: false }) === undefined) continue;
      if (!statSync(path).isFile())
        throw new Error(`payload is not a regular file: ${path}`);
      const content = readFileSync(path, "utf8").replaceAll(
        "{{PLUGIN_DIR}}",
        () => plugin.path,
      );
      const identity = hashContext(content);
      if (
        params.reconstruct ||
        prior?.policy !== policyHash ||
        files[name] !== identity
      )
        context.push(content);
      files[name] = identity;
    }
    domains[plugin.path] = { policy: policyHash, files };
  }
  const body = { version: 1, scope, domains };
  return {
    context: context.join("\n\n"),
    receipt: JSON.stringify({
      ...body,
      checksum: hashContext(JSON.stringify(body)),
    }),
    activeRoots: Object.keys(domains),
  };
}

/**
 * runs one native context registration: a plugin's own payload, or Essential's delivery for every plugin
 * @param root current plugin root
 * @param event native hook event
 * @param payloadName selected payload basename or delivery token
 * @param enrollment {@link ENROLLMENT_ARGUMENT} when the plugin has no registration of its own for tool calls
 */
export function runNativeDomainHook(
  root: string,
  event: string,
  payloadName: string,
  enrollment?: string,
): void {
  const harness = process.env.PLUGIN_ROOT
    ? "codex"
    : process.env.GROK_PLUGIN_ROOT
      ? "grok"
      : process.env.CLAUDE_PLUGIN_ROOT
        ? "claude"
        : undefined;
  if (!harness || !root) throw new Error("plugin root unset");
  let input: JsonRecord;
  try {
    input = asRecord(JSON.parse(readFileSync(0, "utf8"))) ?? {};
  } catch {
    input = {};
  }
  if (harness === "grok") {
    runGrokDelivery(event, payloadName, input);
    return;
  }
  // under another harness Grok's own delivery has nothing to carry, and a finished call activates nothing
  if (payloadName === GROK_DELIVERY || event === "PostToolUse") return;
  const actor = nonemptyString(input.agent_id ?? input.agentId);
  const call: HookCall = {
    harness,
    event,
    input,
    session: nonemptyString(input.session_id ?? input.sessionId),
    actor,
    audience:
      event === "SubagentStart" ||
      actor ||
      input.agent_type ||
      input.subagentType
        ? "subagent"
        : "main",
    cwd: realpathSync(nonemptyString(input.cwd) ?? process.cwd()),
  };
  if (payloadName === SHARED_DELIVERY) {
    deliverEnrolledContext(call);
    return;
  }
  // shared delivery cannot reach a plugin that failed to enroll, so its context is delivered now, needed or not
  const isUnconditional =
    enrollment === ENROLLMENT_ARGUMENT && !enrollPlugin(call, root);
  const context = takeNewContext({ call, root, payloadName, isUnconditional });
  if (context) addContext(event, context);
}

/**
 * delivers the newly applicable context of every plugin enrolled in the session
 *
 * One plugin's failure is reported and passed over, because its own registrations already fail where the user sees it.
 * @param call tool call about to run
 */
function deliverEnrolledContext(call: HookCall): void {
  let roots: readonly string[] = [];
  try {
    roots = readEnrolledRoots(call);
  } catch (error) {
    process.stderr.write(
      `enrolled context unavailable: ${(error as Error).message}\n`,
    );
  }
  const contexts: string[] = [];
  for (const root of roots)
    for (const payloadName of ["ALLAGENT", "MAINAGENT"])
      try {
        if (!readdirSync(join(root, "hooks")).includes(`${payloadName}.md`))
          continue;
        const context = takeNewContext({ call, root, payloadName });
        if (context) contexts.push(context);
      } catch (error) {
        process.stderr.write(
          `${payloadName} context of ${root} unavailable: ${(error as Error).message}\n`,
        );
      }
  if (contexts.length > 0) addContext(call.event, contexts.join("\n\n"));
}

/**
 * resolves one plugin payload the agent has not been given yet and records it as delivered
 * @param params payload to resolve and the hook event asking for it
 * @param params.call hook event that supplies the evidence and the agent's identity
 * @param params.root plugin root as the harness names it
 * @param params.payloadName payload basename
 * @param params.isUnconditional whether to deliver without evidence that matches the plugin's policy
 * @returns newly applicable context, empty when there is none
 */
function takeNewContext({
  call,
  root,
  payloadName,
  isUnconditional = false,
}: {
  readonly call: HookCall;
  readonly root: string;
  readonly payloadName: string;
  readonly isUnconditional?: boolean;
}): string {
  const { harness, event, input, session, actor, audience, cwd } = call;
  if (payloadName === "MAINAGENT" && audience !== "main") return "";
  const canonicalRoot = realpathSync(root);
  const identity: ReceiptIdentity | undefined =
    session && (audience === "main" || actor)
      ? [harness, session, actor ?? null, cwd, canonicalRoot, audience, payloadName]
      : undefined;
  const result = resolveDomainContext({
    plugins: [{ name: basename(canonicalRoot), path: root }],
    audience,
    cwd,
    evidence: {
      ...input,
      tool_name: input.tool_name ?? input.toolName,
      tool_input: input.tool_input ?? input.toolInput,
      agent_type: input.agent_type ?? input.subagentType,
    },
    receipt: identity ? readDomainReceipt(identity) : undefined,
    reset:
      event === "SessionStart" &&
      !["resume", "compact"].includes(nonemptyString(input.source) ?? ""),
    payloadNames: [payloadName],
    isUnconditional,
  });
  if (identity) writeDomainReceipt(identity, result.receipt);
  return result.context;
}

/** Grok's documented ceiling on one additionalContext delivery */
const GROK_CONTEXT_LIMIT = 10_000;

/** Grok's file-reading tool, under its own and its Claude Code name */
const GROK_READ_TOOLS = new Set(["read_file", "Read"]);

/** calls refused while an over-cap context file stays unread, after which calls run and the pointer rides their output */
const GROK_HOLD_LIMIT = 3;

interface GrokDeliveryFiles {
  /** receipt of the context the session has been given */
  readonly marker: string;
  /** context written but not yet delivered, with the calls held for it */
  readonly pending: string;
  /** the full context, attached to the next call or, past Grok's cap, read by the model */
  readonly context: string;
}

interface GrokPending {
  /** receipt recorded as delivered once the context reaches the model or the hold is released */
  readonly receipt: string;
  /** calls refused so far while the context is undelivered */
  readonly holds: number;
  /** whether the context fits Grok's cap and rides the next call's PreToolUse additionalContext */
  readonly inline: boolean;
}

/**
 * delivers every enabled Grok plugin's context through Essential's own registrations
 *
 * Grok shows only the first denying hook's reason, cut to about 250 characters,
 * and drops every hook's additionalContext on a denied call, so one hook carries
 * all plugins' payloads and the other plugins' registrations stay silent. A
 * session's first call, a subagent's included, and the first call after
 * compaction are refused once with a short reason that names no file; the calls
 * after it run with the full context as PreToolUse additionalContext until one
 * of them has run, so a deny from another hook never consumes it. Only a context
 * past Grok's cap goes to a file the model is pointed at: every call but the read
 * of that file is held until a successful read has run, at most
 * {@link GROK_HOLD_LIMIT} times, and the first call to run past that limit carries
 * the pointer in its PostToolUse additionalContext and ends the hold. A call is
 * refused only once its refusal is recorded, so unwritable state never holds a
 * call. Later newly applicable payloads ride PostToolUse additionalContext once
 * their call has run; an addition past Grok's cap goes to the context file and
 * holds the same way.
 * @param event native hook event
 * @param payloadName registered payload token; only {@link SHARED_DELIVERY} and {@link GROK_DELIVERY} deliver
 * @param input hook input Grok wrote to standard input
 */
function runGrokDelivery(
  event: string,
  payloadName: string,
  input: JsonRecord,
): void {
  if (payloadName !== SHARED_DELIVERY && payloadName !== GROK_DELIVERY) return;
  const session =
    nonemptyString(input.session_id ?? input.sessionId) ??
    nonemptyString(process.env.GROK_SESSION_ID);
  const data = nonemptyString(process.env.GROK_PLUGIN_DATA);
  if (!session || !data) return;
  const folder = join(data, "context");
  const key = hashContext(session).slice(0, 16);
  const files: GrokDeliveryFiles = {
    marker: join(folder, `${key}.json`),
    pending: join(folder, `${key}.pending.json`),
    context: join(folder, `${key}.md`),
  };
  // compaction discards what the model was told, so the next call holds again
  if (event === "PostCompact") {
    for (const path of [files.marker, files.pending]) rmSync(path, { force: true });
    return;
  }
  if (event !== "PreToolUse" && event !== "PostToolUse") return;
  const pending = existsSync(files.context)
    ? readGrokPending(files.pending)
    : undefined;
  const delivered = readGrokState(files.marker);
  if (pending !== undefined || delivered === undefined)
    holdUntilRead(event, input, files, pending);
  else if (event === "PostToolUse") deliverGrokAdditions(input, delivered, files);
}

/**
 * holds a session's first call, then delivers its context inline or, past Grok's cap, through a bounded file hold
 * @param event PreToolUse or PostToolUse
 * @param input hook input
 * @param files the session's delivery files
 * @param pending the undelivered context's state, if one is written
 */
function holdUntilRead(
  event: string,
  input: JsonRecord,
  files: GrokDeliveryFiles,
  pending: GrokPending | undefined,
): void {
  if (pending?.inline) return deliverInline(event, files, pending);
  const reading = pending !== undefined && readsFile(input, files.context);
  if (event === "PostToolUse") {
    if (pending === undefined) return;
    // delivered once the read has run and returned the file
    const read = reading && readSucceeded(input.toolResult ?? input.tool_response);
    if (!read && pending.holds < GROK_HOLD_LIMIT) return;
    // past the limit this call ran unheld, so its output carries the pointer instead
    if (!read)
      addContext(
        "PostToolUse",
        `Your installed plugins' instructions for this session are in ${files.context}. Read it with your file-reading tool before you continue.`,
      );
    if (writeGrokState(files.marker, pending.receipt))
      rmSync(files.pending, { force: true });
    return;
  }
  if (reading || (pending?.holds ?? 0) >= GROK_HOLD_LIMIT) return;
  let receipt = pending?.receipt;
  let inline = false;
  if (receipt === undefined) {
    try {
      const result = resolveDomainContext({
        plugins: enabledGrokPlugins(),
        audience: grokAudience(input),
        cwd: realpathSync(nonemptyString(input.cwd) ?? process.cwd()),
        evidence: grokEvidence(input),
        reset: true,
      });
      if (!result.context) {
        writeGrokState(files.marker, result.receipt);
        return;
      }
      mkdirSync(dirname(files.context), { recursive: true, mode: 0o700 });
      writeFileSync(files.context, `${result.context}\n`, { mode: 0o600 });
      receipt = result.receipt;
      inline = result.context.length <= GROK_CONTEXT_LIMIT;
    } catch (error) {
      // refuse once so the failure is seen, then let the session work without it
      if (writeGrokState(files.marker, "{}"))
        holdCall(
          `Plugin context is unavailable: ${clip((error as Error).message, 140)}. Retry and continue without it.`,
        );
      return;
    }
  }
  // a refusal is issued only once it is counted, so unwritable state never holds a call
  const holds = (pending?.holds ?? 0) + 1;
  if (!writeGrokState(files.pending, JSON.stringify({ receipt, holds, inline })))
    return;
  // the over-cap pointer names the file as the user's own plugins' instructions so a model does not dismiss it as
  // untrusted tool output, and stays under 230 characters for plugin data under a 32-character macOS home
  holdCall(
    inline
      ? "Your installed plugins' instructions for this session arrive with your next tool call; retry this call."
      : `Your installed plugins' instructions for this session are in ${files.context}. Read it with your file-reading tool, then retry.`,
  );
}

/**
 * attaches a held session's context to each call until one of them has run
 * @param event PreToolUse or PostToolUse
 * @param files the session's delivery files
 * @param pending the undelivered context's state
 */
function deliverInline(
  event: string,
  files: GrokDeliveryFiles,
  pending: GrokPending,
): void {
  if (event === "PostToolUse") {
    if (writeGrokState(files.marker, pending.receipt))
      rmSync(files.pending, { force: true });
    return;
  }
  const context = readGrokState(files.context)?.trimEnd();
  if (context) addContext("PreToolUse", context);
}

/**
 * delivers newly applicable payloads after a call has run, holding for a file past Grok's cap
 * @param input hook input
 * @param delivered receipt of what the session already received
 * @param files the session's delivery files
 */
function deliverGrokAdditions(
  input: JsonRecord,
  delivered: string,
  files: GrokDeliveryFiles,
): void {
  let result: DomainContextResult;
  try {
    result = resolveDomainContext({
      plugins: enabledGrokPlugins(),
      audience: grokAudience(input),
      cwd: realpathSync(nonemptyString(input.cwd) ?? process.cwd()),
      evidence: grokEvidence(input),
      receipt: delivered,
    });
  } catch (error) {
    process.stderr.write(
      `plugin context additions unavailable: ${(error as Error).message}\n`,
    );
    return;
  }
  let context = result.context;
  if (context.length > GROK_CONTEXT_LIMIT) {
    // the session's context file is already read, so it carries the addition and later calls hold for it
    writeFileSync(files.context, `${context}\n`, { mode: 0o600 });
    writeGrokState(
      files.pending,
      JSON.stringify({ receipt: result.receipt, holds: 0, inline: false }),
    );
    context = `Your installed plugins' new instructions for this session are in ${files.context}. Read it with your file-reading tool before you continue.`;
  }
  if (context) addContext("PostToolUse", context);
  // recorded only after the output is written, so an unwritten delivery repeats
  writeGrokState(files.marker, result.receipt);
}

function addContext(event: string, context: string): void {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: event, additionalContext: context },
    }) + "\n",
  );
}

function holdCall(reason: string): void {
  process.stdout.write(JSON.stringify({ decision: "deny", reason }) + "\n");
}

function clip(text: string, length: number): string {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
}

function grokAudience(input: JsonRecord): Audience {
  return nonemptyString(input.subagentType ?? input.agent_type)
    ? "subagent"
    : "main";
}

function grokEvidence(input: JsonRecord): JsonRecord {
  return {
    ...input,
    tool_name: input.tool_name ?? input.toolName,
    tool_input: input.tool_input ?? input.toolInput,
    agent_type: input.agent_type ?? input.subagentType,
  };
}

/** whether a call reads exactly the given file with Grok's file-reading tool */
function readsFile(input: JsonRecord, file: string): boolean {
  if (!GROK_READ_TOOLS.has(String(input.toolName ?? input.tool_name))) return false;
  const toolInput = asRecord(input.toolInput ?? input.tool_input);
  const target = nonemptyString(
    toolInput?.target_file ?? toolInput?.file_path ?? toolInput?.path,
  );
  if (!target) return false;
  try {
    return (
      realpathSync(resolve(nonemptyString(input.cwd) ?? process.cwd(), target)) ===
      realpathSync(file)
    );
  } catch {
    return false;
  }
}

/** whether a read's tool result returned file content rather than an error */
function readSucceeded(result: unknown): boolean {
  let parsed = result;
  if (typeof parsed === "string")
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return false;
    }
  const record = asRecord(parsed);
  return record?.type === "ReadFile" && asRecord(record.FileContent) !== undefined;
}

/**
 * lists the enabled, trusted plugins Grok loads, one root per plugin name
 * @returns plugin roots whose payloads Grok delivery may carry
 */
function enabledGrokPlugins(): DomainPlugin[] {
  const essentialRoot = realpathSync(join(import.meta.dirname, ".."));
  // a Grok install is read from Grok's own record; the command is needed only for a plugin Grok loads from Claude Code
  const plugins = readGrokRegistryPlugins(essentialRoot) ?? readGrokPlugins();
  const chosen = new Map<string, DomainPlugin>();
  for (const plugin of plugins) {
    if (!plugin.enabled || !plugin.trusted) continue;
    const sibling =
      dirname(realpathSync(plugin.path)) === dirname(essentialRoot);
    if (!chosen.has(plugin.name) || sibling)
      chosen.set(plugin.name, { name: plugin.name, path: plugin.path });
  }
  return [...chosen.values()];
}

function readGrokState(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function readGrokPending(path: string): GrokPending | undefined {
  try {
    const state = asRecord(JSON.parse(readFileSync(path, "utf8")));
    return typeof state?.receipt === "string" &&
      Number.isInteger(state.holds) &&
      typeof state.inline === "boolean"
      ? { receipt: state.receipt, holds: state.holds as number, inline: state.inline }
      : undefined;
  } catch {
    return undefined;
  }
}

function writeGrokState(path: string, state: string): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const staged = `${path}.${randomUUID()}`;
    writeFileSync(staged, state, { mode: 0o600 });
    renameSync(staged, path);
    return true;
  } catch {
    return false;
  }
}

/**
 * records that shared delivery carries a plugin's context on this session's tool calls
 *
 * Each root has its own file, so plugins that enroll at the same moment never overwrite each other. A prompt rewrites
 * the file even when it exists: macOS purges temporary files left alone for about three days, and the renewal is what
 * tells a loaded plugin from one the session has since lost.
 * @param call hook event of the plugin's own registration
 * @param root plugin root as the harness names it
 * @returns whether the plugin is enrolled
 */
function enrollPlugin(call: HookCall, root: string): boolean {
  try {
    // not every plugin registers on a subagent's start, so renewing there would leave the others behind
    if (call.event === "SubagentStart") {
      if (readEnrolledRoots(call).includes(root)) return true;
      throw new Error("the session holds none for this plugin");
    }
    const folder = enrollmentFolder(call);
    makeOwnFolder(receiptFolder());
    makeOwnFolder(folder);
    writeOwnRecord(folder, hashContext(realpathSync(root)), {
      identity: enrollmentIdentity(call),
      root,
    });
    return true;
  } catch (error) {
    process.stderr.write(
      `context enrollment unavailable: ${(error as Error).message}\n`,
    );
    return false;
  }
}

/**
 * lists the plugins whose context shared delivery carries in this session
 * @param call hook event naming the session
 * @returns plugin roots as their harness names them, in a stable order
 */
function readEnrolledRoots(call: HookCall): readonly string[] {
  const folder = enrollmentFolder(call);
  for (const path of [receiptFolder(), folder]) {
    if (!existsSync(path)) return [];
    if (!isOwnFolder(path)) throw new Error("unsafe receipt directory");
  }
  const identity = JSON.stringify(enrollmentIdentity(call));
  const enrollments = readdirSync(folder)
    // a file still being written carries a longer name
    .filter((name) => /^[0-9a-f]{64}\.json$/.test(name))
    .flatMap((name) => {
      const stored = readOwnRecord(folder, basename(name, ".json"));
      return typeof stored?.root === "string" &&
        JSON.stringify(stored.identity) === identity
        ? [{ root: stored.root, renewedAt: lstatSync(join(folder, name)).mtimeMs }]
        : [];
    });
  const newest = Math.max(...enrollments.map(({ renewedAt }) => renewedAt));
  const isSettling = Date.now() - newest <= ENROLLMENT_SETTLE_MS;
  return enrollments
    .filter(
      ({ renewedAt }) => isSettling || newest - renewedAt <= ENROLLMENT_LAPSE_MS,
    )
    .map(({ root }) => root)
    .sort();
}

function enrollmentIdentity(call: HookCall): readonly string[] {
  if (!call.session) throw new Error("the hook input names no session");
  return [call.harness, call.session];
}

/** a folder per session, so a tool call never lists the receipts of every other session */
function enrollmentFolder(call: HookCall): string {
  return join(
    receiptFolder(),
    hashContext(JSON.stringify(enrollmentIdentity(call))),
  );
}

/**
 * reads an identity-bound receipt, treating absent or corrupt evidence as no delivery
 * @param identity exact harness or projection session identity
 * @returns previously acknowledged delivery
 */
export function readDomainReceipt(
  identity: ReceiptIdentity,
): string | undefined {
  const stored = readOwnRecord(
    receiptFolder(),
    hashContext(JSON.stringify(identity)),
  );
  return JSON.stringify(stored?.identity) === JSON.stringify(identity) &&
    typeof stored?.receipt === "string"
    ? stored.receipt
    : undefined;
}

/**
 * atomically persists delivery evidence without retaining request text
 * @param identity exact harness or projection session identity
 * @param receipt validated delivery receipt
 * @returns whether durable persistence succeeded
 */
export function writeDomainReceipt(
  identity: ReceiptIdentity,
  receipt: string,
): boolean {
  try {
    const folder = receiptFolder();
    makeOwnFolder(folder);
    writeOwnRecord(folder, hashContext(JSON.stringify(identity)), {
      identity,
      receipt,
    });
    return true;
  } catch (error) {
    const receiptError = error as Error;
    process.stderr.write(
      `context receipt unavailable: ${receiptError.message}\n`,
    );
    return false;
  }
}

/**
 * retires the exact receipt when its host reports the session deleted
 * @param identity exact harness or projection session identity
 */
export function deleteDomainReceipt(identity: ReceiptIdentity): void {
  const folder = receiptFolder();
  if (!isOwnFolder(folder)) return;
  const path = join(folder, `${hashContext(JSON.stringify(identity))}.json`);
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) unlinkSync(path);
}

function receiptFolder(): string {
  return join(tmpdir(), `alvis-domain-context-${process.getuid?.() ?? "user"}`);
}

/** whether a path is this user's own directory rather than a link or another user's */
function isOwnFolder(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isDirectory() === true && stat.uid === process.getuid?.();
}

function makeOwnFolder(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!isOwnFolder(path)) throw new Error("unsafe receipt directory");
}

/** reads a stored record, treating an unsafe folder and a missing, linked, or corrupt file as none */
function readOwnRecord(folder: string, key: string): JsonRecord | undefined {
  try {
    const path = join(folder, `${key}.json`);
    return isOwnFolder(folder) && lstatSync(path).isFile()
      ? asRecord(JSON.parse(readFileSync(path, "utf8")))
      : undefined;
  } catch {
    return undefined;
  }
}

/** writes a record under a temporary name first, so no reader ever sees part of it */
function writeOwnRecord(folder: string, key: string, record: JsonRecord): void {
  const temporary = join(folder, `${key}-${randomUUID()}.json`);
  writeFileSync(temporary, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  renameSync(temporary, join(folder, `${key}.json`));
}

function nonemptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function hashContext(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function matchesDomain(policy: JsonRecord, evidence: JsonRecord): boolean {
  const categories = [
    ["request_patterns", String(evidence.prompt ?? "")],
    ["tool_patterns", String(evidence.tool_name ?? "")],
    ["tool_patterns", JSON.stringify(evidence.tool_input ?? {})],
    ["agent_patterns", String(evidence.agent_type ?? "")],
  ] as const;
  return categories.some(([key, value]) => {
    if (
      !Array.isArray(policy[key]) ||
      !policy[key].every((pattern) => typeof pattern === "string")
    )
      throw new Error(`invalid domain policy: ${key}`);
    return policy[key].some((pattern) => new RegExp(pattern, "i").test(value));
  });
}

function readDeliveryReceipt(
  receipt: string | undefined,
  scope: DeliveryScope,
): DeliveryDomains {
  if (receipt === undefined) return {};
  try {
    const parsed = asRecord(JSON.parse(receipt));
    if (parsed === undefined) return {};
    const { checksum, ...body } = parsed;
    // detects accidental edits; this checksum is not adversarial authentication
    if (
      body.version !== 1 ||
      checksum !== hashContext(JSON.stringify(body)) ||
      JSON.stringify(body.scope) !== JSON.stringify(scope)
    )
      return {};
    if (!isDeliveryDomains(body.domains)) return {};
    return body.domains;
  } catch {
    return {};
  }
}

function asRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function requireRecord(value: unknown, message: string): JsonRecord {
  const record = asRecord(value);
  if (record === undefined) throw new Error(message);
  return record;
}

function isDeliveryDomain(value: unknown): value is DeliveryDomain {
  const domain = asRecord(value);
  const files = asRecord(domain?.files);
  return (
    typeof domain?.policy === "string" &&
    files !== undefined &&
    Object.values(files).every((identity) => typeof identity === "string")
  );
}

function isDeliveryDomains(value: unknown): value is DeliveryDomains {
  const domains = asRecord(value);
  return (
    domains !== undefined && Object.values(domains).every(isDeliveryDomain)
  );
}

if (import.meta.main) {
  runNativeDomainHook(
    process.argv[2],
    process.argv[3],
    process.argv[4],
    process.argv[5],
  );
}
