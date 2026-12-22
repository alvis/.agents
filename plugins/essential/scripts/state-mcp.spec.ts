import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { InMemoryTransport } from "@modelcontextprotocol/server@2.4.0";
import { parse, select } from "contextual-markdown@1.1.0";
import { afterEach, describe, expect, it } from "vitest";

import { codexPayload } from "../hooks/scripts/state-guard-test-support.ts";
import { defaultSource, digest, fullSave, pristineSandbox } from "./save-approved-plan-test-support.ts";
import { createStateTree, example, WORK } from "./state-codec/test-support.ts";
import { approvalRecordDirectory } from "./state-tools/approval-record.ts";
import { UNIDENTIFIED, writeCallerRecord } from "./state-tools/caller-record.ts";
import { approvedPlan } from "./state-tools/plan-projection-test-support.ts";
import { workingStream } from "./state-tools/release-test-support.ts";
import { parseStatusLine } from "./state-tools/status-line.ts";
import { createStateServer, guardEnforced, TOOL_USE_META } from "./state-mcp.ts";

import type { ChildProcessWithoutNullStreams } from "node:child_process";

import type { CallerIdentity } from "./state-tools/caller-record.ts";

/** a tool result as the server sends it */
interface ToolResult {
  readonly content: readonly { readonly type: string; readonly text: string }[];
  readonly isError?: boolean;
}

/** a fixture checkout whose remote `resolve-state-workspace` maps to a state root under a sandbox HOME */
interface Fixture {
  readonly repository: string;
  readonly home: string;
  readonly records: string;
  readonly stateRoot: string;
}

/** a connected server */
interface Served {
  readonly request: (method: string, params: unknown) => Promise<Record<string, any>>;
  readonly call: (input: {
    readonly name: string;
    readonly args: Record<string, unknown>;
    readonly caller?: CallerIdentity;
    readonly toolUseId?: string;
  }) => Promise<ToolResult>;
}

const plugin = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(plugin, ".codex-plugin/plugin.json"), "utf8")) as { mcpServers: string };
const codex = (JSON.parse(readFileSync(join(plugin, manifest.mcpServers), "utf8")) as { mcpServers: { state: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv } } }).mcpServers.state;
const server = resolve(import.meta.dirname, "state-mcp.ts");
const children: ChildProcessWithoutNullStreams[] = [];
const sandboxes: string[] = [];
const main: CallerIdentity = { role: "main", session: "session-a" };
const update = { stream: WORK, dryRun: true, ops: [{ set: "@nextOwner", to: "generalist-engineer" }] };
const work = (fixture: Fixture): string => join(fixture.stateRoot, "works", WORK);
/** the reply's status line, read back into fields */
const status = (result: ToolResult) => parseStatusLine(result.content[0]?.text ?? "");
/** the prose under the reply's status line */
const body = (result: ToolResult): string => {
  const text = result.content[0]?.text ?? "";
  const newline = text.indexOf("\n");

  return newline === -1 ? "" : text.slice(newline + 1);
};
/** a whole-call refusal as the server sends it: the `refused · ` the prose opened with moves into the status line */
const refusal = (why: string) => ({ content: [{ type: "text", text: `refused · unchanged · recovery=Correct the request\n${why}` }], isError: true });

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  for (const sandbox of sandboxes.splice(0)) {
    spawnSync("chmod", ["-R", "u+w", sandbox]);
    rmSync(sandbox, { recursive: true, force: true });
  }
});

/**
 * builds the fixture
 * @returns its paths
 */
function fixture(): Fixture {
  const sandbox = mkdtempSync(join(tmpdir(), "state-mcp-"));
  const repository = join(sandbox, "repository");
  const records = join(sandbox, "tmp");
  const home = join(sandbox, "home");
  const stateRoot = join(home, ".agents/states/github.com/example/demo");
  const tree = createStateTree();

  sandboxes.push(sandbox);
  tree.write("memories/tech-lead/MEMORY.mdcx", example("memory"));
  mkdirSync(records);
  mkdirSync(repository);
  spawnSync("git", ["init", "-q"], { cwd: repository });
  spawnSync("git", ["remote", "add", "origin", "https://github.com/example/demo.git"], { cwd: repository });
  cpSync(tree.root, stateRoot, { recursive: true });
  rmSync(tree.root, { recursive: true, force: true });

  return { repository, home, records, stateRoot };
}

/**
 * wraps a JSON-RPC message channel as request and tool-call helpers, and initializes the server
 * @param send writes one message
 * @param listen registers the handler of every message the server sends
 * @param records where caller records go
 * @returns the helpers
 */
async function client(send: (message: unknown) => void, listen: (handler: (message: Record<string, any>) => void) => void, records: string | undefined): Promise<Served> {
  const pending = new Map<number, (message: Record<string, any>) => void>();
  let next = 0;

  listen((message) => pending.get(message.id as number)?.(message));

  const request = async (method: string, params: unknown): Promise<Record<string, any>> => {
    const id = ++next;
    const answered = new Promise<Record<string, any>>((settle) => pending.set(id, settle));

    send({ jsonrpc: "2.0", id, method, params });

    return answered;
  };
  const call: Served["call"] = async ({ name, args, caller, toolUseId }) => {
    if (caller !== undefined) writeCallerRecord(name, args, caller, records === undefined ? {} : { base: records });

    return (await request("tools/call", { name, arguments: args, ...(toolUseId === undefined ? {} : { _meta: { [TOOL_USE_META]: toolUseId } }) })).result as ToolResult;
  };

  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  return { request, call };
}

/**
 * builds the server in this process over a linked in-memory transport; its caller records live in the fixture, never in the directory a live session's server reads
 * @param where the fixture
 * @param overrides environment entries and the working directory
 * @returns the connected server
 */
async function inProcess(where: Fixture, overrides: { readonly env?: NodeJS.ProcessEnv; readonly cwd?: string } = {}): Promise<Served> {
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();

  await createStateServer({ env: { PATH: process.env.PATH, HOME: where.home, CLAUDE_CODE_SESSION_ID: "stale-session", ...overrides.env }, cwd: overrides.cwd ?? where.repository, records: where.records }).connect(serverSide);

  const served = client(
    (message) => void clientSide.send(message as never),
    (handler) => {
      clientSide.onmessage = handler as never;
    },
    where.records,
  );

  await clientSide.start();

  return served;
}

/**
 * starts the server as the harness does, over stdio in a Bun child process
 * @param options the fixture and host configuration
 * @param options.where the fixture
 * @param options.launcher the Codex launch configuration, when testing that host
 * @returns the connected server
 */
async function overStdio({ where, launcher }: { readonly where: Fixture; readonly launcher?: typeof codex }): Promise<Served> {
  // the test runner is Bun, so its own executable starts the server on every platform; the shared install cache spares the fixture's empty home a cold download
  const child = spawn(launcher?.command ?? process.execPath, launcher?.args ?? ["--install=force", server], {
    cwd: launcher ? resolve(plugin, launcher.cwd) : where.repository,
    env: { PATH: process.env.PATH, HOME: where.home, BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? join(homedir(), ".bun", "install", "cache"), TMPDIR: join(where.home, "server-tmp"), ESSENTIAL_STATE_CALLER_BASE: where.records, ...(launcher?.env ?? { ESSENTIAL_STATE_GUARD: "enforced", CLAUDE_CODE_SESSION_ID: "stale-session" }) },
  });

  children.push(child);

  return client(
    (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    (handler) => createInterface({ input: child.stdout }).on("line", (line) => handler(JSON.parse(line) as Record<string, any>)),
    where.records,
  );
}

/**
 * holds the fixture stream's lease for another session through the `state-lease` command
 * @param where the fixture
 */
function leaseElsewhere(where: Fixture): void {
  spawnSync(resolve(import.meta.dirname, "state-lease"), ["acquire", "--work-dir", work(where), "--capability", "pm", "--session", "other-session"], { encoding: "utf8" });
}

describe("manifest:state server", () => {
  it("should launch Codex's state server from the plugin folder it starts in when no plugin root reaches it", () => {
    const launcher = codex.args[1] ?? "";
    const impostor = mkdtempSync(join(tmpdir(), "state-mcp-impostor-"));

    sandboxes.push(impostor);

    // a PATH without bun stops the launch at `exec`, after every check of the root has passed
    const own = spawnSync("sh", ["-c", launcher, "state-mcp"], { cwd: resolve(plugin, codex.cwd), encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    const other = spawnSync("sh", ["-c", launcher, "state-mcp"], { cwd: impostor, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });

    expect([own.status, own.stderr]).toEqual([127, expect.stringContaining("bun")]);
    expect([other.status, other.stderr.trim()]).toEqual([1, `essential state server: no scripts/state-mcp.ts under plugin root '${realpathSync(impostor)}'`]);
  });

  it("should refuse to launch from a plugin root that is not the essential plugin", () => {
    const launcher = (JSON.parse(readFileSync(join(plugin, ".mcp.json"), "utf8")) as { mcpServers: { state: { args: string[] } } }).mcpServers.state.args[1] ?? "";
    const impostor = mkdtempSync(join(tmpdir(), "state-mcp-impostor-"));

    sandboxes.push(impostor);
    mkdirSync(join(impostor, "scripts"));
    mkdirSync(join(impostor, ".claude-plugin"));
    writeFileSync(join(impostor, "scripts/state-mcp.ts"), "");
    writeFileSync(join(impostor, ".claude-plugin/plugin.json"), JSON.stringify({ name: "impostor" }));

    const result = spawnSync("sh", ["-c", launcher, "state-mcp", impostor], { encoding: "utf8", env: { PATH: process.env.PATH } });

    expect([result.status, result.stderr.trim()]).toEqual([1, `essential state server: plugin root '${impostor}' is not the essential plugin`]);
  });
});

describe("fn:guardEnforced", () => {
  it("should enforce the guard unless the harness opts into advisory mode", () => {
    expect([guardEnforced({}), guardEnforced({ ESSENTIAL_STATE_GUARD: "enforced" }), guardEnforced({ ESSENTIAL_STATE_GUARD: "advisory" })]).toEqual([true, true, false]);
  });
});

describe("fn:createStateServer", { timeout: 30_000 }, () => {
  it("should finish with one proof, start the successor, and refuse a repeated finish without new events", async () => {
    const where = fixture();
    const state = join(work(where), "state.mdcx");
    writeFileSync(state, workingStream());
    const { request, call } = await inProcess(where);
    const listed = (await request("tools/list", {})).result;
    const samples: { input: { name: string; arguments: Record<string, unknown> }; result: ToolResult }[] = [];
    const run = async (name: string, args: Record<string, unknown>) => {
      const result = await call({ name, args, caller: main });
      samples.push({ input: { name, arguments: args }, result });
      return result;
    };
    const key = crypto.randomUUID();
    const proof = { uri: "goal.mdcx#sc-1", revision: "de45d685" };
    const finish = { finish: "task-REL01", proof };
    const narrow = { view: "runnable", fields: ["summary"] };
    const resume = await run("state_read", { stream: WORK, items: [{ view: "brief" }, narrow] });
    expect(status(resume)).toMatchObject({ items: ["ok", "ok"] });
    const result = await run("state_update", {
      stream: WORK, idempotencyKey: key, ops: [finish, { start: "task-REL02" }], read: [narrow],
    });
    expect(status(result)).toMatchObject({ effect: "committed", reads: ["ok"] });
    expect(result.content[0]?.text).toContain("task-REL02");
    const persisted = parse(readFileSync(state, "utf8"));
    expect(select(persisted, { ref: finish.finish })[0]?.node).toMatchObject({ attributes: { status: "done" } });
    expect(select(persisted, { ref: "task-REL02" })[0]?.node).toMatchObject({ attributes: { status: "working" } });
    const journal = join(work(where), "state/journal.mdcx");
    const after = readFileSync(journal, "utf8");
    const events = select(parse(after), { node: "state:event", where: { subject: finish.finish } });
    expect(events).toMatchObject([{ node: { attributes: { eventType: "status", summary: "Finished task-REL01" } } }]);
    const replay = await run("state_update", { stream: WORK, replay: key });
    expect(status(replay).code).toBe("already_committed");
    const repeat = await run("state_update", { stream: WORK, idempotencyKey: crypto.randomUUID(), ops: [finish] });
    expect(repeat.isError).toBe(true);
    expect(readFileSync(journal, "utf8")).toBe(after);
    if (process.env.STATE_BENCH === "1") {
      const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
      console.info(JSON.stringify({
        tools: Object.fromEntries(listed.tools.map((tool: { name: string }) => [tool.name, bytes(tool)])),
        calls: samples.length, inputs: samples.map(({ input }) => bytes(input)), results: samples.map(({ result }) => bytes(result)),
      }));
    }
  });

  it("should measure matched SDK sandbox requests without retaining payloads", async () => {
    const { request, call } = await inProcess(fixture());
    const listed = await request("tools/list", {});
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    for (const { inputSchema } of listed.result.tools) {
      const references = new Map<string, number>();
      JSON.stringify(inputSchema, (key, value) => {
        if (value?.format === "date-time") {
          const utc = new RegExp(value.pattern);
          expect(utc.test("2026-12-17T15:56:00Z")).toBe(true);
          expect(utc.test("2026-12-17T15:56:00+01:00")).toBe(false);
        }
        if (key === "$ref") {
          expect(value).toMatch(/^#\/\$defs\/[a-zA-Z]/);
          const name = value.split("/").pop();
          expect(inputSchema.$defs[name]).toBeDefined();
          references.set(name, (references.get(name) ?? 0) + 1);
        }
        return value;
      });
      for (const name of Object.keys(inputSchema.$defs ?? {})) expect(references.get(name)).toBeGreaterThan(1);
    }
    const workload = [
      { name: "state_read", args: { stream: WORK, items: [{ view: "brief" }, { view: "runnable" }] } },
      { name: "state_update", args: update },
      { name: "state_update", args: { ...update, dryRun: false, ops: [{ ...update.ops[0], expect: "nobody" }] } },
    ];
    const results = [];
    for (const item of workload) results.push(await call({ ...item, caller: main }));
    expect(status(results[2]!).code).toBe("stale");
    if (process.env.STATE_BENCH === "1") console.info(JSON.stringify({
      toolsBytes: bytes(listed.result), calls: results.length, errors: results.filter(item => item.isError).length,
      requestBytes: workload.map(bytes), resultBytes: results.map(bytes),
    }));
  });

  it("should recover an unanswered record across processes and distinguishes deliberate repeats", async () => {
    const where = fixture();
    const server = await inProcess(where);
    const ops = [{ record: "sync", subject: "release", summary: "Release proof" }];
    const args = { stream: WORK, ops, idempotencyKey: crypto.randomUUID() };
    const send = (client: Served, payload = args, caller = main) => client.call({ name: "state_update", args: payload, caller });
    const journal = join(work(where), "state/journal.mdcx");
    const events = () => readFileSync(journal, "utf8").split("Release proof").length - 1;
    expect((await server.call({ name: "state_update", args: { stream: WORK, ops }, caller: main })).isError).toBe(true);
    expect(events()).toBe(0);
    const fresh = status(await send(server));
    expect(fresh).toMatchObject({ code: "ok", effect: "committed", request: args.idempotencyKey });
    expect(events()).toBe(1);
    const restarted = await overStdio({ where });
    const lookup = (replay: string) => restarted.call({ name: "state_update", args: { stream: WORK, replay }, caller: main });
    const committed = { code: "already_committed", effect: "committed", original: "ok", replayed: true, historical: true };
    expect(status(await send(restarted))).toMatchObject(committed);
    expect(status(await lookup(args.idempotencyKey))).toMatchObject(committed);
    const invalid = { code: "invalid_replay", effect: "unchanged" };
    expect(status(await lookup(crypto.randomUUID()))).toMatchObject(invalid);
    expect(status(await send(server, { ...args, ops: [{ ...ops[0], subject: "changed" }] }))).toMatchObject(invalid);
    expect((await send(server, args, { ...main, session: "other" })).isError).toBe(true);
    expect((await send(server, { ...args, stream: "other" })).isError).toBe(true);
    expect(events()).toBe(1);
    expect(status(await send(server, { ...args, idempotencyKey: crypto.randomUUID() })).code).toBe("ok");
    expect(status(await send(restarted))).toMatchObject(committed);
    expect(status(await lookup(args.idempotencyKey))).toMatchObject(committed);
    expect(events()).toBe(2);
  });

  it("should retry a blocked keyed record after release without taking over or duplicating it", async () => {
    const where = fixture();
    leaseElsewhere(where);
    const server = await inProcess(where);
    const args = { stream: WORK, idempotencyKey: crypto.randomUUID(), ops: [{ record: "sync", subject: "release", summary: "Lease retry" }] };
    const send = (client: Served, payload: Record<string, unknown> = args) => client.call({ name: "state_update", args: payload, caller: main });
    const replay = { stream: WORK, replay: args.idempotencyKey };
    expect(status(await send(server))).toMatchObject({ code: "lease_lost", effect: "unchanged", lease: "foreign" });
    const next = await inProcess(where);
    expect(status(await send(next, replay))).toMatchObject({ code: "lease_lost", effect: "unchanged", replayed: true });
    expect(status(await send(next, { ...args, read: [{ view: "brief" }] })).code).toBe("invalid_replay");
    rmSync(join(work(where), "lease.json"));
    expect(status(await send(next)).effect).toBe("committed");
    expect(status(await send(server))).toMatchObject({ replayed: true, effect: "committed" });
    expect(readFileSync(join(work(where), "state/journal.mdcx"), "utf8").split("Lease retry")).toHaveLength(2);
  });

  it("should give a keyed update its session's lease back after a restart, once the old server cannot be writing", async () => {
    const where = fixture();
    const lease = join(work(where), "lease.json");
    const journal = () => readFileSync(join(work(where), "state/journal.mdcx"), "utf8");
    const left = (heartbeatAge: number) => {
      const dead = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);

      writeFileSync(lease, JSON.stringify({ ...JSON.parse(readFileSync(lease, "utf8")), server_pid: dead, heartbeat_epoch: Math.floor(Date.now() / 1000) - heartbeatAge }));
    };

    await (await inProcess(where)).call({ name: "state_stream", args: { stream: WORK, action: "lease", op: "ensure" }, caller: main });
    left(5);
    // the folder the server process stages its transaction in
    mkdirSync(join(where.home, "server-tmp"));

    const args = { stream: WORK, idempotencyKey: crypto.randomUUID(), ops: [{ record: "sync", subject: "release", summary: "Restart proof" }] };
    const restarted = await overStdio({ where });
    const early = await restarted.call({ name: "state_update", args, caller: main });

    expect(status(early)).toMatchObject({ code: "lease_lost", effect: "unchanged", lease: "orphaned" });
    expect(early.content[0]?.text).toContain("resend the same call");
    expect(journal()).not.toContain("Restart proof");

    left(120);

    const landed = await restarted.call({ name: "state_update", args, caller: main });

    expect(status(landed), landed.content[0]?.text).toMatchObject({ code: "ok", effect: "committed" });
    expect(landed.content[0]?.text).toContain("took back this session's own lease after a server restart");
    expect(journal().split("Restart proof")).toHaveLength(2);
    expect(journal()).toMatch(/eventType: lease[^\n]*took back this session's own lease/);
    expect(status(await restarted.call({ name: "state_update", args, caller: main })).code).toBe("already_committed");
  });

  it("should distinguish a missing replay from a durable preflight refusal", async () => {
    const { call } = await inProcess(fixture());
    const replay = crypto.randomUUID();
    const lookup = () => call({ name: "state_update", args: { stream: WORK, replay }, caller: main });
    expect(status(await lookup())).toMatchObject({ code: "invalid_replay", effect: "unchanged" });
    const args = { stream: WORK, idempotencyKey: replay, ops: [{ set: "@nextOwner", to: "x", expect: "nobody" }] };
    expect(status(await call({ name: "state_update", args, caller: main })).code).toBe("stale");
    expect(status(await lookup())).toMatchObject({ code: "stale", effect: "unchanged", replayed: true });
  });

  it.each([false, true])("should finish a leaf once across reconnects, held=%s", async held => {
    const where = fixture();
    const state = join(work(where), "state.mdcx");
    writeFileSync(state, workingStream());
    const { call } = await inProcess(where);
    if (held) await call({ name: "state_stream", args: { stream: WORK, action: "lease", op: "ensure" }, caller: main });
    const args = { stream: WORK, idempotencyKey: crypto.randomUUID(), ops: [{ finish: "task-REL01", summary: "Notes written", evidence: [{ uri: "goal.mdcx#sc-1" }] }], read: [{ view: "runnable" }] };
    const result = await call({ name: "state_update", args, caller: main });
    expect(status(result), result.content[0]?.text).toMatchObject({ code: "ok", effect: "committed" });
    expect(result.content[0]?.text).toContain("task-REL02");
    expect(readFileSync(state, "utf8")).toMatch(/status: done.*#task-REL01/);
    const journal = join(work(where), "state/journal.mdcx");
    const after = readFileSync(journal, "utf8");
    expect(after).toContain("Notes written");
    const replay = { stream: WORK, replay: status(result).request };
    const next = await inProcess(where);
    expect(status(await next.call({ name: "state_update", args: replay, caller: main })).code).toBe("already_committed");
    expect((await next.call({ name: "state_update", args: replay, caller: { ...main, session: "other" } })).isError).toBe(true);
    expect((await next.call({ name: "state_update", args: { ...args, ...replay }, caller: main })).isError).toBe(true);
    expect(readFileSync(journal, "utf8")).toEqual(after);
  });

  it("should reject malformed operations and lease combinations before acquiring", async () => {
    const where = fixture();
    const { call } = await inProcess(where);
    for (const op of [{ finish: "task-REL01", proof: {} },
      { finish: "task-REL01", summary: "Done" }, { finish: "task-REL01", evidence: "ev-tests", summary: "Done" },
      { record: "invalid", subject: "test", summary: "Done" }, { decide: "a", provenance: "source", headline: "Test", decision: "A", rationale: "B" }]) {
      const result = await call({ name: "state_update", args: { stream: WORK, ops: [op] }, caller: main });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("ops.0.");
    }
    expect((await call({ name: "state_stream", args: { stream: WORK, action: "lease", op: "release", takeover: true }, caller: main })).isError).toBe(true);
    expect(existsSync(join(work(where), "lease.json"))).toBe(false);
  });

  it("should keep an empty search and a mixed batch usable, but flags missing mutations", async () => {
    const { call } = await inProcess(fixture());
    const empty = await call({ name: "state_find", args: { stream: WORK, text: "zzzqqq", count: true } });
    expect(status(empty)).toMatchObject({ code: "empty", effect: "unchanged" });
    expect(empty.isError).toBeUndefined();
    const mixed = await call({ name: "state_read", args: { stream: WORK, items: [{ view: "brief" }, { doc: "decisions/missing" }] } });
    expect(status(mixed)).toMatchObject({ code: "mixed", items: ["ok","not_found"] });
    expect(mixed.isError).toBeUndefined();
    const missing = await call({ name: "state_update", caller: main, args: { ...update, stream: "not-here", dryRun: false } });
    expect(status(missing)).toMatchObject({ code: "not_found", effect: "unchanged" });
    expect(missing.isError).toBe(true);
  });

  it("should distinguish committed writes with failed reads from failed mutations", async () => {
    const { call } = await inProcess(fixture());
    const args = { ...update, idempotencyKey: crypto.randomUUID(), dryRun: false, read: [{ doc: "decisions/missing" }] };
    const result = await call({ name: "state_update", caller: main, args });
    expect(status(result)).toMatchObject({ code: "read_failed", effect: "committed" });
    for (const payload of [args, { stream: WORK, replay: args.idempotencyKey }]) {
      const replay = await call({ name: "state_update", caller: main, args: payload });
      expect(status(replay)).toMatchObject({ code: "already_committed", effect: "committed", original: "read_failed", historical: true, replayed: true });
    }
    expect(result.isError).toBeUndefined();
  });

  it("should refuse a write without a caller record in an empty environment", async () => {
    const { call } = await inProcess(fixture());

    expect(await call({ name: "state_update", args: update })).toEqual(refusal(UNIDENTIFIED));
  });

  it("should run a write without a caller record as the main agent's in advisory mode", async () => {
    const { call } = await inProcess(fixture(), { env: { ESSENTIAL_STATE_GUARD: "advisory" } });

    const result = await call({ name: "state_update", args: update });

    expect([result.isError, body(result).split("\n")[0]]).toEqual([undefined, "dry run · would write · atlas-billing state r8 · state.mdcx 2,007 bytes"]);
  });

  it("should record a keyed event once without a caller record in advisory mode, even after a restart", async () => {
    const where = fixture();
    const env = { ESSENTIAL_STATE_GUARD: "advisory" };
    const args = { stream: WORK, idempotencyKey: crypto.randomUUID(), ops: [{ record: "sync", subject: "release", summary: "Advisory proof" }] };

    expect(status(await (await inProcess(where, { env })).call({ name: "state_update", args }))).toMatchObject({ code: "ok", effect: "committed" });
    expect(status(await (await inProcess(where, { env })).call({ name: "state_update", args }))).toMatchObject({ code: "already_committed", effect: "committed", replayed: true });
    expect(readFileSync(join(work(where), "state/journal.mdcx"), "utf8").split("Advisory proof")).toHaveLength(2);
  });

  it("should refuse an unidentified state_stream write while status and check run", async () => {
    const { call } = await inProcess(fixture());

    const [open, status, check] = [await call({ name: "state_stream", args: { action: "open", stream: WORK } }), await call({ name: "state_stream", args: { action: "status", stream: WORK } }), await call({ name: "state_stream", args: { action: "check", stream: WORK } })];

    expect(open).toEqual(refusal(UNIDENTIFIED));
    expect([status.isError, check.isError, status.content[0]?.text, check.content[0]?.text]).toEqual([undefined, undefined, expect.stringContaining(WORK), expect.stringMatching(/\S/)]);
    expect([status.content[0]?.text, check.content[0]?.text]).not.toContain(`refused · ${UNIDENTIFIED}`);
  });

  it("should run a state-wide check for a subagent through the server and refuse an unknown scope", async () => {
    const { call } = await inProcess(fixture());
    const subagent: CallerIdentity = { role: "subagent", agent: "code-quality-critic", session: "session-sub" };

    const [state, stream, unknown] = [
      await call({ name: "state_stream", args: { action: "check", scope: "state" }, caller: subagent }),
      await call({ name: "state_stream", args: { action: "check", scope: "work", stream: WORK }, caller: subagent }),
      await call({ name: "state_stream", args: { action: "check", scope: "everything" }, caller: subagent }),
    ];

    expect([state.isError, stream.isError, unknown.isError]).toEqual([undefined, undefined, true]);
    expect([state.content[0]?.text, stream.content[0]?.text]).toEqual([expect.stringMatching(/\nthe state root has \d+ structural finding\(s\)\n/), expect.stringMatching(new RegExp(`\\n${WORK} has \\d+ structural finding\\(s\\)\\n`))]);
  });

  it("should refuse an unidentified phase move", async () => {
    const { call } = await inProcess(fixture());

    for (const action of ["submit", "complete", "reopen", "publish", "park", "unpark"]) {
      expect(await call({ name: "state_stream", args: { action, stream: WORK, summary: "Moved." } })).toEqual(refusal(UNIDENTIFIED));
    }
  });

  it("should declare the phase moves and their inputs in the state_stream schema", async () => {
    const { request } = await inProcess(fixture());

    const listed = await request("tools/list", {});
    const tool = listed.result.tools.find((candidate: { name: string }) => candidate.name === "state_stream");
    const property = (key: string) => {
      const field = tool.inputSchema.properties[key];
      return field.$ref ? { ...tool.inputSchema.$defs[field.$ref.split("/").pop()], ...field } : field;
    };

    expect(property("action").enum).toEqual(expect.arrayContaining(["handover", "submit", "complete", "reopen", "publish", "park", "unpark", "archive"]));
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["plan", "reason", "retrospective", "source", "op", "skip", "takeover", "submission", "blockedOn", "landing", "pullRequests", "promotion", "outlives", "decisionDispositions", "completedAt"]));
    expect(property("submission").oneOf).toHaveLength(2);
    expect(property("completedAt")).toMatchObject({ format: "date-time", examples: ["2026-12-17T15:56:00Z"] });
    const summary = new RegExp(property("summary").pattern);
    expect(summary.test("  synced  ")).toBe(true);
    expect(summary.test(" \t ")).toBe(false);
    expect(property("action").enum).toContain("check-plan");
  });

  it("should report an absent lease release as unchanged", async () => {
    const { call } = await inProcess(fixture());
    const result = await call({ name: "state_stream", args: { action: "lease", op: "release", stream: WORK }, caller: main });
    expect(status(result)).toMatchObject({ code: "ok", effect: "unchanged" });
  });

  it("should hold the lease under the record's session rather than a stale environment one", async () => {
    const where = fixture();
    const { call } = await inProcess(where);

    await call({ name: "state_stream", args: { action: "lease", op: "ensure", stream: WORK }, caller: main });

    expect(readFileSync(join(work(where), "lease.json"), "utf8")).toContain('"session-a"');
  });

  it("should use the nested Codex PreToolUse workspace once and refuse a replay from the plugin folder", async () => {
    const where = fixture();
    const { call } = await overStdio({ where, launcher: codex });
    const args = { stream: WORK, doc: "stream" };
    const guard = spawnSync(join(plugin, "hooks/scripts/state-guard"), {
      cwd: where.repository,
      env: { PATH: process.env.PATH, HOME: where.home, PLUGIN_ROOT: plugin, ESSENTIAL_STATE_CALLER_BASE: where.records },
      input: JSON.stringify(codexPayload("mcp__state__state_read", { doc: "stream", stream: WORK }, { cwd: where.repository })),
    });

    const read = await call({ name: "state_read", args });
    const replay = await call({ name: "state_read", args });
    const write = await call({ name: "state_update", args: update });
    const diagnostic = replay.content[0]?.text;

    expect(guard.status).toBe(0);
    expect([read.isError, status(read).code, body(read)]).toEqual([undefined, "ok", expect.stringMatching(/^stream ·/)]);
    expect({ error: replay.isError, diagnostic, writeRefusal: diagnostic?.includes(UNIDENTIFIED) }).toEqual({
      error: true,
      diagnostic: expect.stringMatching(/PreToolUse.*mcp__state__state_read/),
      writeRefusal: false,
    });
    expect(write).toEqual(refusal(UNIDENTIFIED));
  });

  it("should approve once in the caller's workspace when Codex runs from an installed plugin outside Git", fullSave, async () => {
    const sandbox = pristineSandbox();
    const installed = mkdtempSync(join(tmpdir(), "installed-essential-"));
    sandboxes.push(installed);
    cpSync(plugin, installed, { recursive: true });
    const where = { repository: sandbox.root, home: sandbox.env.HOME, records: sandbox.root, stateRoot: resolve(sandbox.work, "../..") };
    const stream = "approved-hook";
    const journal = join(sandbox.work, "state/journal.mdcx");
    rmSync(join(sandbox.work, "lease.json"));
    mkdirSync(join(sandbox.work, "state"), { recursive: true });
    writeFileSync(journal, example("journal").replaceAll(WORK, stream));
    const plan = approvedPlan();
    const approvals = approvalRecordDirectory({ TMPDIR: join(where.home, "server-tmp") });
    mkdirSync(approvals, { recursive: true });
    writeFileSync(join(approvals, `${digest(defaultSource)}.json`), JSON.stringify({ source: defaultSource, session: main.session, plan_sha256: digest(plan) }), { mode: 0o600 });
    const { call } = await overStdio({ where, launcher: { ...codex, cwd: installed } });
    const name = "state_stream";
    const caller = { ...main, cwd: where.repository };
    const args = { action: "approve-plan", stream, plan, source: defaultSource };

    const preview = await call({ name, caller, args: { action: "check-plan", stream, plan } });
    expect(status(preview), body(preview)).toMatchObject({ code: "ok", effect: "preview" });
    const missing = await call({ name, caller: main, args });
    const unbound = await call({ name, caller, args: { ...args, source: "codex:unknown" } });
    expect([status(missing).code, status(unbound).code, existsSync(join(sandbox.work, "lease.json"))]).toEqual(["refused", "refused", false]);

    const saved = await call({ name, caller, args });
    expect(status(saved), body(saved)).toMatchObject({ code: "ok", effect: "committed" });
    expect(status(await call({ name, caller, args }))).toMatchObject({ code: "ok", effect: "unchanged" });
    expect(readFileSync(join(sandbox.work, "artifacts/plan-approvals", `${digest(plan)}.txt`), "utf8")).toBe(plan);
    expect(readFileSync(join(sandbox.work, "state.mdcx"), "utf8")).toContain("task-HKE");
    expect(readFileSync(journal, "utf8").match(/eventType: revision/g)).toHaveLength(1);
  });

  it("should never use a Codex server's checkout when the caller record or its workspace is missing", async () => {
    const { call } = await inProcess(fixture(), { env: codex.env });
    const args = { stream: WORK, doc: "stream" };

    const unrecorded = await call({ name: "state_read", args });
    const missingWorkspace = await call({ name: "state_read", args, caller: main });

    expect([unrecorded.isError, missingWorkspace.isError]).toEqual([true, true]);
  });

  it("should discard conflicting workspace records so neither reads nor writes can claim a leftover", async () => {
    const where = fixture();
    const other = fixture();
    const { call } = await inProcess(where, { cwd: plugin });

    for (const [tool, args] of [["state_read", { stream: WORK, doc: "stream" }], ["state_update", update]] as const) {
      writeCallerRecord(tool, args, { ...main, cwd: where.repository, toolUseId: "one" }, { base: where.records });
      writeCallerRecord(tool, args, { ...main, cwd: other.repository, toolUseId: "two" }, { base: where.records });

      const conflict = await call({ name: tool, args });
      const byId = await call({ name: tool, args, toolUseId: "one" });
      const retry = await call({ name: tool, args });

      expect([conflict.isError, byId.isError, retry.isError]).toEqual([true, true, true]);
    }
  });

  it("should keep an open stream local to its project when a Codex session changes workspaces", async () => {
    const where = fixture();
    const other = fixture();
    spawnSync("git", ["remote", "set-url", "origin", "https://github.com/example/other.git"], { cwd: other.repository });
    cpSync(other.stateRoot, join(where.stateRoot, "..", "other"), { recursive: true });
    const { call } = await inProcess(where, { env: codex.env });

    const opened = await call({ name: "state_stream", args: { action: "open", stream: WORK }, caller: { ...main, cwd: where.repository } });
    const crossed = await call({ name: "state_stream", args: { action: "status" }, caller: { ...main, cwd: other.repository } });
    const original = await call({ name: "state_stream", args: { action: "status" }, caller: { ...main, cwd: where.repository } });

    expect([opened.isError, crossed.isError, original.isError]).toEqual([undefined, true, undefined]);
  });

  it("should default stream to the session's open stream for a read and an update, but not for a memory call", async () => {
    const { call } = await inProcess(fixture());

    await call({ name: "state_stream", args: { action: "open", stream: WORK }, caller: main });

    const [read, written, memory] = [await call({ name: "state_read", args: { doc: "stream" }, caller: main }), await call({ name: "state_update", args: { dryRun: true, ops: update.ops }, caller: main }), await call({ name: "state_read", args: { doc: "memory", agent: "tech-lead" }, caller: main })];

    expect([body(read).split(" · ")[0], body(written).split(" · ").slice(0, 3)]).toEqual(["stream", ["dry run", "would write", "atlas-billing state r8"]]);
    expect([memory.isError, memory.content[0]?.text]).toEqual([undefined, expect.stringContaining("fact-versioned-imports")]);
    expect(body(memory)).not.toMatch(/^stream ·/);
  });

  it("should give a subagent call the session's open stream but its own role", async () => {
    const { call } = await inProcess(fixture());
    const subagent: CallerIdentity = { role: "subagent", agent: "tech-lead", session: "session-a" };

    await call({ name: "state_stream", args: { action: "open", stream: WORK }, caller: main });

    const [read, written] = [await call({ name: "state_read", args: { doc: "stream" }, caller: subagent }), await call({ name: "state_update", args: { dryRun: true, ops: update.ops }, caller: subagent })];

    expect([read.isError, body(read).split(" · ")[0], written.isError, status(written).code, body(written)]).toEqual([undefined, "stream", true, "refused", expect.stringMatching(/^only the main agent writes/)]);
  });

  it("should name the process when neither a record nor the environment names the session", async () => {
    const where = fixture();
    const { call } = await inProcess(where, { env: { ESSENTIAL_STATE_GUARD: "advisory", CLAUDE_CODE_SESSION_ID: undefined } });

    await call({ name: "state_stream", args: { action: "lease", op: "ensure", stream: WORK } });

    expect(readFileSync(join(work(where), "lease.json"), "utf8")).toContain(`"pid-${process.pid}"`);
  });

  it("should take no lease and journal nothing for a dry run", async () => {
    const where = fixture();
    const { call } = await inProcess(where);
    const journal = readFileSync(join(work(where), "state/journal.mdcx"), "utf8");

    await call({ name: "state_update", args: update, caller: main });

    expect([existsSync(join(work(where), "lease.json")), readFileSync(join(work(where), "state/journal.mdcx"), "utf8")]).toEqual([false, journal]);
  });

  it("should report a live lease held elsewhere and not take it", async () => {
    const where = fixture();
    const { call } = await inProcess(where);

    leaseElsewhere(where);

    const before = readFileSync(join(work(where), "lease.json"), "utf8");
    const result = await call({ name: "state_update", args: { ...update, dryRun: false }, caller: main });

    expect(result.content[0]?.text).toContain("other-session");
    expect(readFileSync(join(work(where), "lease.json"), "utf8")).toBe(before);
  });

  it("should refuse every call when the state root does not resolve", async () => {
    const where = fixture();
    const outside = join(where.home, "outside");

    mkdirSync(outside);

    const { call } = await inProcess(where, { cwd: outside });

    const unresolved = refusal(`the state root did not resolve from ${outside}; run resolve-state-workspace --path ${outside} to see why`);

    expect([
      await call({ name: "state_find", args: { text: "contract" } }),
      await call({ name: "state_read", args: { stream: WORK } }),
      await call({ name: "state_update", args: update, caller: main }),
      await call({ name: "state_stream", args: { action: "status", stream: WORK } }),
    ]).toEqual([unresolved, unresolved, unresolved, unresolved]);
  });

  it("should flag stale and failed mutations", async () => {
    const where = fixture();
    const { call } = await inProcess(where);
    const stale = await call({ name: "state_update", args: { stream: WORK, ops: [{ set: "@nextOwner", to: "generalist-engineer", expect: "nobody" }] }, caller: main });

    expect(existsSync(join(work(where), "lease.json"))).toBe(false);
    await call({ name: "state_stream", args: { action: "lease", op: "ensure", stream: WORK }, caller: main });
    chmodSync(work(where), 0o500);

    const failed = await call({ name: "state_update", args: { stream: WORK, ops: [{ set: "@nextOwner", to: "generalist-engineer" }] }, caller: main });

    expect([stale.isError, failed.isError]).toEqual([true, true]);
    expect([status(stale).code, status(failed), body(failed)]).toEqual(["stale", expect.objectContaining({ code: "write_failed", effect: "unknown" }), expect.stringMatching(/^write failed/)]);
  });

  it("should flag a lost lease", async () => {
    const where = fixture();
    const { call } = await inProcess(where);

    await call({ name: "state_stream", args: { action: "lease", op: "ensure", stream: WORK }, caller: main });
    rmSync(join(work(where), "lease.json"));
    leaseElsewhere(where);

    const result = await call({ name: "state_stream", args: { action: "lease", op: "renew", stream: WORK }, caller: main });

    expect([result.isError, status(result).code]).toEqual([true, "lease_lost"]);
  });
});

// each case starts Bun and the state-root resolver, about 1.5 s alone; a full parallel run can triple that past the 5 s default
describe("cmd:state-mcp", { timeout: 30_000 }, () => {
  it("should distinguish another process without the same session token from foreign contention", async () => {
    const where = fixture();
    const first = await overStdio({ where });
    const second = await overStdio({ where });
    const args = { stream: WORK, action: "lease", op: "ensure" };
    expect((await first.call({ name: "state_stream", args, caller: main })).isError).toBeUndefined();
    const before = readFileSync(join(work(where), "lease.json"));
    const orphan = await second.call({ name: "state_stream", args, caller: main });
    const foreign = await second.call({ name: "state_stream", args, caller: { ...main, session: "other" } });
    expect(status(orphan)).toMatchObject({ code: "lease_lost", lease: "orphaned" });
    expect(status(foreign)).toMatchObject({ code: "lease_lost", lease: "foreign" });
    expect(readFileSync(join(work(where), "lease.json"))).toEqual(before);
  });

  it("should list the four state tools after initialize", async () => {
    const { request } = await overStdio({ where: fixture() });

    const listed = await request("tools/list", {});

    expect((listed.result.tools as { name: string }[]).map((tool) => tool.name).sort()).toEqual(["state_find", "state_read", "state_stream", "state_update"]);
  });

  it("should answer a read with the engine's prose as one text item", async () => {
    const { call } = await overStdio({ where: fixture() });

    const result = await call({ name: "state_read", args: { stream: WORK, doc: "stream" } });

    expect([Object.keys(result), result.content.length, result.content[0]?.type]).toEqual([["content"], 1, "text"]);
    expect(result.content[0]?.text).toMatch(/^ok · unchanged\nstream · phase: completed/);
  });

  it("should preview a main caller's update", async () => {
    const { call } = await overStdio({ where: fixture() });

    const result = await call({ name: "state_update", args: update, caller: main });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toMatch(/^dry_run · preview\ndry run · would write · atlas-billing/);
  });

  it("should take only the record bound to the tool-use id the call arrives with", async () => {
    const { call } = await overStdio({ where: fixture() });

    const bound = await call({ name: "state_update", args: update, caller: { ...main, toolUseId: "toolu_a" }, toolUseId: "toolu_a" });
    const crossed = await call({ name: "state_update", args: update, caller: { ...main, toolUseId: "toolu_b" }, toolUseId: "toolu_c" });

    expect([bound.isError, crossed]).toEqual([undefined, refusal(UNIDENTIFIED)]);
  });

  it("should still take a record by its arguments when the call carries no tool-use id", async () => {
    const { call } = await overStdio({ where: fixture() });

    expect((await call({ name: "state_update", args: update, caller: { ...main, toolUseId: "toolu_a" } })).isError).toBeUndefined();
  });

  it("should refuse the same update when the guard recorded no caller", async () => {
    const { call } = await overStdio({ where: fixture() });

    expect(await call({ name: "state_update", args: update })).toEqual(refusal(UNIDENTIFIED));
  });

  it("should let a subagent write its own memory", async () => {
    const { call } = await overStdio({ where: fixture() });

    const result = await call({ name: "state_update", args: { agent: "tech-lead", ops: [{ set: "fact-versioned-imports.lastVerified", to: "2026-12-14" }] }, caller: { role: "subagent", agent: "tech-lead", session: "session-a" } });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toMatch(/^ok/);
  });

  it("should refuse a subagent's update to a stream", async () => {
    const { call } = await overStdio({ where: fixture() });

    const result = await call({ name: "state_update", args: update, caller: { role: "subagent", agent: "tech-lead", session: "session-a" } });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^refused · unchanged · recovery=Correct the request\nonly the main agent writes/);
  });
});
