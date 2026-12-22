#!/usr/bin/env -S bun --install=force
/**
 * the stdio MCP server for the four state tools: `state_find`, `state_read`, `state_update`, and `state_stream`, over the engines in `state-tools/`. Usage and the tools' contracts: `essential:references/state-tools.md`.
 *
 * the server never learns who calls it. The state guard, a PreToolUse hook that does, writes a caller record just before each call (`state-tools/caller-record.ts`); the server takes it when the call arrives. An unidentified call may only read where the harness supplies a project, unless the harness opts into advisory mode
 */
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { McpServer } from "@modelcontextprotocol/server@2.4.0";
import { findSchema, readSchema, updateSchema, streamSchema, invalidAction, wire } from "./state-tools/contracts.ts";

import { citingNodes } from "./state-tools/backlinks.ts";
import { takeCallerRecord, UNIDENTIFIED } from "./state-tools/caller-record.ts";
import { stateFind } from "./state-tools/find.ts";
import { isIntent } from "./state-tools/intents.ts";
import { Requests } from "./state-tools/requests.ts";
import { stateRead } from "./state-tools/read.ts";
import { serializeReply } from "./state-tools/status-line.ts";
import { newStreamSession, READ_ONLY, stateStream } from "./state-tools/stream.ts";
import { stateUpdate } from "./state-tools/update.ts";

import type { CallerRecord } from "./state-tools/caller-record.ts";
import type { StateFindInput, StateFindResult } from "./state-tools/find.ts";
import type { StateReadInput, StateReadResult } from "./state-tools/read.ts";
import type { Reply } from "./state-tools/status-line.ts";
import type { StreamInput, StreamSession, StreamResult } from "./state-tools/stream.ts";
import type { Caller, StateUpdateInput, StateUpdateResult } from "./state-tools/update.ts";

/** what the server is handed rather than reading itself; a test seam */
export interface StateServerOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** the directory the state root is resolved from; default the process's working directory */
  readonly cwd?: string;
  /** the base the caller-record directory goes under; default the fixed base the guard writes under */
  readonly records?: string;
}

/** the plugin folder this script ships in, two levels above it */
const PLUGIN_FOLDER = resolve(import.meta.dirname, "..");

/** Reconnecting transports share only authenticated owners within this process. */
const owners = new Map<string, StreamSession>();
const requests = new Requests();

/** the tool descriptions point at the one reference that owns the contract */
const REFERENCE = "Contract: essential:references/state-tools.md.";

/**
 * builds the server
 * @param options the environment and working directory
 * @returns the server, its four tools registered
 */
export function createStateServer(options: StateServerOptions = {}): McpServer {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  // the variable is a test seam the harness never sets, so the guard and the server both default to the same fixed base
  const base = options.records ?? env.ESSENTIAL_STATE_CALLER_BASE;
  const records = base === undefined || base === "" ? {} : { base };
  const enforced = guardEnforced(env);
  const sessions = new Map<string, StreamSession>();
  const roots = new Map<string, string>();
  // the Codex launch directory identifies no project, even outside the plugin folder
  const project = cwd === PLUGIN_FOLDER || env.ESSENTIAL_STATE_REQUIRE_CALLER_CWD === "1" ? undefined : cwd;

  /**
   * resolves the state root of the call's directory through `resolve-state-workspace` once per directory
   * @param tool the nested tool whose hook must supply the workspace
   * @param record the call's caller record, if any
   * @returns the state root and the workspace directory it resolved from, or the refusal
   */
  const stateRoot = (tool: string, record: CallerRecord | undefined): { readonly root: string; readonly cwd: string } | { readonly refusal: Reply } => {
    const from = record?.cwd ?? project;

    if (from === undefined) return { refusal: refused(`refused · ${tool} cannot identify the project without a matching state guard caller record containing the workspace cwd. In Codex, trust Essential’s hooks and retry. If using functions.exec, verify the host sends PreToolUse for mcp__state__${tool} with the workspace cwd, session_id and matching tool_input.`) };

    const known = roots.get(from) ?? resolveStateRoot(from, env);

    if (known === undefined) return { refusal: refused(`refused · the state root did not resolve from ${from}; run resolve-state-workspace --path ${from} to see why`) };

    roots.set(from, known);

    return { root: known, cwd: from };
  };

  /**
   * the stream session of a harness session, with the call's caller in place of the session's own
   * @param where the state root
   * @param record the call's caller record, if any
   * @returns the session the call runs in
   */
  const sessionFor = (where: string, record: CallerRecord | undefined): StreamSession => {
    // the record's session is the harness's current one; the environment's can be stale after /clear
    const runtime = record?.session ?? env.CLAUDE_CODE_SESSION_ID ?? `pid-${process.pid}`;
    const key = JSON.stringify([where, runtime]);
    const pool = record === undefined ? sessions : owners;
    const base = pool.get(key) ?? newStreamSession(where, { runtime, caller: { role: "main" } });

    pool.set(key, base);

    const caller: Caller = record?.role === "subagent" ? { role: "subagent", ...(record.agent === undefined ? {} : { agent: record.agent }) } : { role: "main" };

    // a subagent shares the session's leases and open stream but keeps its own role; the base object stays the main agent's
    return caller.role === "main" ? base : { ...base, caller };
  };

  const server = new McpServer({ name: "state", version: "1.0.0" });

  server.registerTool(
    "state_find",
    { description: `Search state documents across streams. ${REFERENCE}`, inputSchema: wire(findSchema) },
    (args, ctx) => {
      const record = takeCallerRecord("state_find", args, { ...records, ...toolUse(ctx) });
      const located = stateRoot("state_find", record);

      if ("refusal" in located) return serializeReply(located.refusal);

      const result = stateFind(located.root, args as StateFindInput);

      return serializeReply(reply(result));
    },
  );

  server.registerTool(
    "state_read",
    { description: `Read state documents or nodes. ${REFERENCE}`, inputSchema: wire(readSchema) },
    (args, ctx) => {
      const record = takeCallerRecord("state_read", args, { ...records, ...toolUse(ctx) });
      const located = stateRoot("state_read", record);

      if ("refusal" in located) return serializeReply(located.refusal);

      const result = stateRead(located.root, withOpenStream(args as StateReadInput, sessionFor(located.root, record)));

      return serializeReply(reply(result));
    },
  );

  server.registerTool(
    "state_update",
    { description: `Apply ops atomically. Intents, append and insert need stream and idempotencyKey. ${REFERENCE}`, inputSchema: wire(updateSchema) },
    (args, ctx) => {
      const record = takeCallerRecord("state_update", args, { ...records, ...toolUse(ctx) });

      if (record === undefined && enforced) return serializeReply(refused(`refused · ${UNIDENTIFIED}`));

      const located = stateRoot("state_update", record);

      if ("refusal" in located) return serializeReply(located.refusal);

      const session = sessionFor(located.root, record);
      const input = withOpenStream(args as unknown as StateUpdateInput, session);
      const execute = (payload: StateUpdateInput, staged?: (documents: ReadonlyMap<string, string>) => void): Reply => {
        const directory = (id: string) => join(located.root, "works", id);
        const lease = session.leases.access(directory);
        let blocked: StreamResult | undefined;
        const result = stateUpdate(located.root, payload, {
          caller: session.caller, staged,
          lease: {
            ...lease,
            status(workId) {
              // The engine asks only after validation, immediately before the transaction.
              if (session.caller.role === "main" && !session.leases.tokenFor(workId, directory(workId))) {
                const ensured = stateStream(session, { action: "lease", op: "ensure", stream: workId });
                if (ensured.status !== "ok") {
                  blocked = ensured;
                  return { status: "lost", detail: ensured.text };
                }
              }
              return lease.status(workId);
            },
          },
          citing: (opened, refs, depth) => citingNodes(opened, refs, depth),
        });
        return reply(blocked ?? { ...result, text: session.leases.scrub(result.text) }, true);
      };
      if (args.idempotencyKey && !args.stream && !input.dryRun) return serializeReply(refused("Name the stream explicitly so the request survives a restart"));
      if (!input.dryRun && input.stream && input.ops?.some(op => isIntent(op) || "append" in op || "insert" in op) && !args.idempotencyKey)
        return serializeReply(refused("Supply a fresh idempotencyKey UUID before appending. Reuse it with identical arguments after a lost reply"));
      // advisory mode runs every unrecorded call as the main agent's, so its keyed writes share one restart-stable owner
      const owner = record?.role === "main" && record.session ? [record.cwd ?? project ?? cwd, record.session] : record === undefined && !enforced && args.idempotencyKey ? [project ?? cwd, "advisory"] : undefined;
      if (!owner || !input.stream || input.dryRun) {
        // a dry run writes nothing, so a key sent with it has nothing to protect
        if (args.idempotencyKey && !input.dryRun) return serializeReply(refused("Keyed writes require an authenticated main session and stream"));
        return serializeReply(args.replay ? refused("Replay requires the original authenticated main session") : execute(input));
      }
      // serialized after the replay wrapper, so the request ID and replay flags reach the status line
      return serializeReply(requests.run(located.root, JSON.stringify([located.root, realpathSync(owner[0]), owner[1]]), input, args.replay, execute,
        { directory: join(env.HOME ?? homedir(), ".agents", "state-requests"), id: args.idempotencyKey, args }));
    },
  );

  server.registerTool(
    "state_stream",
    {
      description: `Run a work stream's lifecycle and move its phase. ${REFERENCE}`,
      inputSchema: wire(streamSchema),
    },
    (args, ctx) => {
      const record = takeCallerRecord("state_stream", args, { ...records, ...toolUse(ctx) });

      if (record === undefined && (args.action === "check-plan" || (enforced && !READ_ONLY.has(args.action)))) return serializeReply(refused(`refused · ${UNIDENTIFIED}`));

      const located = stateRoot("state_stream", record);

      if ("refusal" in located) return serializeReply(located.refusal);

      const invalid = invalidAction(args);
      if (invalid) return serializeReply(refused(invalid));
      const result = stateStream(sessionFor(located.root, record), args as unknown as StreamInput, {
        helper: { cwd: located.cwd, env },
      });

      return serializeReply(reply(result, !READ_ONLY.has(args.action), args.action === "check-plan"));
    },
  );

  return server;
}

/** the `_meta` key Claude Code sends each `tools/call` with: the same id the PreToolUse payload's `tool_use_id` carries (recorded payloads of Claude Code 2.1.339, `state-guard.fixtures.ts`) */
export const TOOL_USE_META = "claudecode/toolUseId";

/**
 * the harness's id of the call being served, so only the guard's record for that very call identifies it
 * @param ctx the SDK's request context
 * @param ctx.mcpReq the request, whose `_meta` the client sent
 * @param ctx.mcpReq._meta the request's metadata
 * @returns the id as a take option, or nothing when the client sent none
 */
export function toolUse(ctx: { readonly mcpReq?: { readonly _meta?: Readonly<Record<string, unknown>> } }): { readonly toolUseId?: string } {
  const id = ctx.mcpReq?._meta?.[TOOL_USE_META];

  return typeof id === "string" && id !== "" ? { toolUseId: id } : {};
}

/**
 * whether a call without a caller record is unidentified: always, unless the harness, which then runs no state guard, opts into advisory mode
 * @param env the server's environment
 * @returns false only under `ESSENTIAL_STATE_GUARD=advisory`
 */
export function guardEnforced(env: NodeJS.ProcessEnv): boolean {
  return env.ESSENTIAL_STATE_GUARD !== "advisory";
}

/**
 * fills in the session's open stream when a stream call names none; a call naming an agent and no stream reads or writes that agent's memory, so it stays as sent
 * @param input the call
 * @param session the session
 * @returns the call, with its stream
 */
function withOpenStream<T extends { readonly stream?: string; readonly agent?: string }>(input: T, session: StreamSession): T {
  if (input.stream !== undefined || input.agent !== undefined || session.open === undefined) return input;

  return { ...input, stream: session.open };
}

/**
 * resolves the state root the way the state hooks do, through `resolve-state-workspace`
 * @param cwd the directory to resolve from
 * @param env the environment, whose HOME locates the root
 * @returns the absolute state root, or undefined when it does not resolve
 */
function resolveStateRoot(cwd: string, env: NodeJS.ProcessEnv): string | undefined {
  const resolved = spawnSync(resolve(import.meta.dirname, "resolve-state-workspace"), ["--path", cwd], { encoding: "utf8", env });

  try {
    const stateRoot = (JSON.parse(resolved.stdout) as { readonly state_root?: unknown }).state_root;

    return typeof stateRoot === "string" && stateRoot !== "" ? stateRoot : undefined;
  } catch {
    return undefined;
  }
}

type Outcome = StateReadResult | StateFindResult | StreamResult | StateUpdateResult;

const recovery = {
  ok: "", empty: "", dry_run: "", stale: "Read current fields and revise expect",
  refused: "Correct the request", not_found: "Check the stream and target ref",
  parse_error: "Inspect document diagnostics", legacy_stream: "Migrate the stream first",
  unsupported: "Use a literal search", truncated: "Continue omitted items",
  lease_lost: "Check holder and expiry before retrying", write_failed: "Reconcile files before retrying",
  unverified: "Read committed files before retrying", partial: "Reconcile landed steps only",
  failed: "Inspect state before retrying", needs_repair: "Resend the same source and plan with a format repair",
} satisfies Record<Outcome["status"], string>;

/**
 * shapes an engine outcome as a tool result, preserving the mutation verdict even when an attached read failed
 * @param result the engine outcome
 * @param mutation whether the call could have written
 * @param preview whether the call only previewed a write
 * @returns the reply, its status not yet serialized
 */
function reply(result: Outcome, mutation = false, preview = false): Reply {
  const { status, text } = result;
  const items = "results" in result ? result.results?.map(item => item.status) : undefined;
  const reads = "readStatuses" in result ? result.readStatuses : undefined;
  const partial = status === "partial" || ("partial" in result && result.partial);
  const success = (code: string) => ["ok", "empty", "dry_run"].includes(code);
  const mixed = items?.some(success) && items.some(code => !success(code));
  const readFailed = reads?.some(code => !success(code));
  const code = partial ? "partial" : mixed ? "mixed" : readFailed && status === "ok" ? "read_failed" : status;
  const effect = partial || (mutation && ["unverified", "failed", "write_failed"].includes(status)) ? "unknown"
    : status === "dry_run" || (preview && status === "ok") ? "preview"
    : mutation && !("unchanged" in result && result.unchanged) && (status === "ok" || status === "needs_repair") ? "committed" : "unchanged";
  const next = code === "read_failed" ? "Retry only the read" : code === "mixed" ? "Retry only failed items" : recovery[code];
  return {
    text,
    status: { code, effect, ...(items && { items }), ...(reads && { reads }),
      ...("leaseState" in result && { leaseState: result.leaseState }),
      ...("stale" in result && result.stale !== undefined && result.stale.length > 0 && { stale: result.stale }),
      ...("warning" in result && result.warning !== undefined && { warning: result.warning }), ...(next && { recovery: next }) },
    ...(!mixed && !success(status) ? { isError: true as const } : {}),
  };
}

/**
 * a whole-call refusal
 * @param text why
 * @returns the reply, marked as an error
 */
function refused(text: string): Reply {
  return reply({ status: "refused", text });
}

if (import.meta.main) {
  // loaded here alone, so a test that builds the server in process never resolves the stdio entry
  const { StdioServerTransport } = await import("@modelcontextprotocol/server@2.4.0/stdio");

  await createStateServer().connect(new StdioServerTransport());
}
