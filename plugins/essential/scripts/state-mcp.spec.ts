import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { InMemoryTransport } from "@modelcontextprotocol/server@2.4.0";
import { afterEach, describe, expect, it } from "vitest";

import { createStateTree, example, WORK } from "./state-codec/test-support.ts";
import { UNIDENTIFIED, writeCallerRecord } from "./state-tools/caller-record.ts";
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
  readonly call: (name: string, args: Record<string, unknown>, caller?: CallerIdentity) => Promise<ToolResult>;
}

const server = resolve(import.meta.dirname, "state-mcp.ts");
const children: ChildProcessWithoutNullStreams[] = [];
const sandboxes: string[] = [];
const main: CallerIdentity = { role: "main", session: "session-a" };
const update = { stream: WORK, dryRun: true, ops: [{ set: "@nextOwner", to: "generalist-engineer" }] };
const work = (fixture: Fixture): string => join(fixture.stateRoot, "works", WORK);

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
  const call = async (name: string, args: Record<string, unknown>, caller?: CallerIdentity, toolUseId?: string): Promise<ToolResult> => {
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
 * @param where the fixture
 * @returns the connected server
 */
async function overStdio(where: Fixture): Promise<Served> {
  // the test runner is Bun, so its own executable starts the server on every platform; the shared install cache spares the fixture's empty home a cold download
  const child = spawn(process.execPath, ["--install=force", server], {
    cwd: where.repository,
    env: { PATH: process.env.PATH, HOME: where.home, BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR ?? join(homedir(), ".bun", "install", "cache"), TMPDIR: join(where.home, "server-tmp"), ESSENTIAL_STATE_CALLER_BASE: where.records, ESSENTIAL_STATE_GUARD: "enforced", CLAUDE_CODE_SESSION_ID: "stale-session" },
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
  const plugin = resolve(import.meta.dirname, "..");

  it("should launch Codex's state server from the plugin folder it starts in when no plugin root reaches it", () => {
    const manifest = JSON.parse(readFileSync(join(plugin, ".codex-plugin/plugin.json"), "utf8")) as { mcpServers: string };
    const server = (JSON.parse(readFileSync(join(plugin, manifest.mcpServers), "utf8")) as { mcpServers: { state: { args: string[]; cwd: string } } }).mcpServers.state;
    const launcher = server.args[1] ?? "";
    const impostor = mkdtempSync(join(tmpdir(), "state-mcp-impostor-"));

    sandboxes.push(impostor);

    // a PATH without bun stops the launch at `exec`, after every check of the root has passed
    const own = spawnSync("sh", ["-c", launcher, "state-mcp"], { cwd: resolve(plugin, server.cwd), encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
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
  it("should refuse a write without a caller record in an empty environment", async () => {
    const { call } = await inProcess(fixture());

    expect(await call("state_update", update)).toEqual({ content: [{ type: "text", text: `refused · ${UNIDENTIFIED}` }], isError: true });
  });

  it("should run a write without a caller record as the main agent's in advisory mode", async () => {
    const { call } = await inProcess(fixture(), { env: { ESSENTIAL_STATE_GUARD: "advisory" } });

    const result = await call("state_update", update);

    expect([result.isError, result.content[0]?.text.split("\n")[0]]).toEqual([undefined, "dry run · would write · atlas-billing state r8 · state.mdcx 2,007 bytes"]);
  });

  it("should refuse an unidentified state_stream write while status and check run", async () => {
    const { call } = await inProcess(fixture());

    const [open, status, check] = [await call("state_stream", { action: "open", stream: WORK }), await call("state_stream", { action: "status", stream: WORK }), await call("state_stream", { action: "check", stream: WORK })];

    expect(open).toEqual({ content: [{ type: "text", text: `refused · ${UNIDENTIFIED}` }], isError: true });
    expect([status.isError, check.isError, status.content[0]?.text, check.content[0]?.text]).toEqual([undefined, undefined, expect.stringContaining(WORK), expect.stringMatching(/\S/)]);
    expect([status.content[0]?.text, check.content[0]?.text]).not.toContain(`refused · ${UNIDENTIFIED}`);
  });

  it("should refuse an unidentified phase move", async () => {
    const { call } = await inProcess(fixture());

    for (const action of ["submit", "complete", "reopen"]) {
      expect(await call("state_stream", { action, stream: WORK, summary: "Moved." })).toEqual({ content: [{ type: "text", text: `refused · ${UNIDENTIFIED}` }], isError: true });
    }
  });

  it("should declare the phase moves and their inputs in the state_stream schema", async () => {
    const { request } = await inProcess(fixture());

    const listed = await request("tools/list", {});
    const tool = (listed.result.tools as { name: string; inputSchema: { properties: Record<string, { enum?: string[] }> } }[]).find((candidate) => candidate.name === "state_stream");

    expect(tool?.inputSchema.properties.action?.enum).toEqual(expect.arrayContaining(["handover", "submit", "complete", "reopen", "archive"]));
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["plan", "source", "op", "skip", "takeover", "submission", "blockedOn", "landing", "pullRequests", "promotion", "outlives", "decisionDispositions", "completedAt"]));
    expect(tool?.inputSchema.properties.submission).toEqual({});
  });

  it("should hold the lease under the record's session rather than a stale environment one", async () => {
    const where = fixture();
    const { call } = await inProcess(where);

    await call("state_stream", { action: "lease", op: "ensure", stream: WORK }, main);

    expect(readFileSync(join(work(where), "lease.json"), "utf8")).toContain('"session-a"');
  });

  it("should locate the state root from the call's recorded directory when the server runs in its plugin folder", async () => {
    const where = fixture();
    const { call } = await inProcess(where, { cwd: resolve(import.meta.dirname, "..") });

    const [unrecorded, recorded] = [await call("state_read", { stream: WORK, doc: "stream" }), await call("state_read", { stream: WORK, doc: "stream" }, { ...main, cwd: where.repository })];

    expect(unrecorded).toEqual({ content: [{ type: "text", text: `refused · ${UNIDENTIFIED}, and this server runs in its plugin folder, so only a recorded call names the project` }], isError: true });
    expect([recorded.isError, recorded.content[0]?.text]).toEqual([undefined, expect.stringMatching(/^stream ·/)]);
  });

  it("should default stream to the session's open stream for a read and an update, but not for a memory call", async () => {
    const { call } = await inProcess(fixture());

    await call("state_stream", { action: "open", stream: WORK }, main);

    const [read, written, memory] = [await call("state_read", { doc: "stream" }, main), await call("state_update", { dryRun: true, ops: update.ops }, main), await call("state_read", { doc: "memory", agent: "tech-lead" }, main)];

    expect([read.content[0]?.text.split(" · ")[0], written.content[0]?.text.split(" · ").slice(0, 3)]).toEqual(["stream", ["dry run", "would write", "atlas-billing state r8"]]);
    expect([memory.isError, memory.content[0]?.text]).toEqual([undefined, expect.stringContaining("fact-versioned-imports")]);
    expect(memory.content[0]?.text).not.toMatch(/^stream ·/);
  });

  it("should give a subagent call the session's open stream but its own role", async () => {
    const { call } = await inProcess(fixture());
    const subagent: CallerIdentity = { role: "subagent", agent: "tech-lead", session: "session-a" };

    await call("state_stream", { action: "open", stream: WORK }, main);

    const [read, written] = [await call("state_read", { doc: "stream" }, subagent), await call("state_update", { dryRun: true, ops: update.ops }, subagent)];

    expect([read.isError, read.content[0]?.text.split(" · ")[0], written.isError, written.content[0]?.text]).toEqual([undefined, "stream", true, expect.stringMatching(/^refused · only the main agent writes/)]);
  });

  it("should name the process when neither a record nor the environment names the session", async () => {
    const where = fixture();
    const { call } = await inProcess(where, { env: { ESSENTIAL_STATE_GUARD: "advisory", CLAUDE_CODE_SESSION_ID: undefined } });

    await call("state_stream", { action: "lease", op: "ensure", stream: WORK });

    expect(readFileSync(join(work(where), "lease.json"), "utf8")).toContain(`"pid-${process.pid}"`);
  });

  it("should take no lease and journal nothing for a dry run", async () => {
    const where = fixture();
    const { call } = await inProcess(where);
    const journal = readFileSync(join(work(where), "state/journal.mdcx"), "utf8");

    await call("state_update", update, main);

    expect([existsSync(join(work(where), "lease.json")), readFileSync(join(work(where), "state/journal.mdcx"), "utf8")]).toEqual([false, journal]);
  });

  it("should report a live lease held elsewhere and not take it", async () => {
    const where = fixture();
    const { call } = await inProcess(where);

    leaseElsewhere(where);

    const before = readFileSync(join(work(where), "lease.json"), "utf8");
    const result = await call("state_update", { ...update, dryRun: false }, main);

    expect(result.content[0]?.text).toContain("other-session");
    expect(readFileSync(join(work(where), "lease.json"), "utf8")).toBe(before);
  });

  it("should refuse every call when the state root does not resolve", async () => {
    const where = fixture();
    const outside = join(where.home, "outside");

    mkdirSync(outside);

    const { call } = await inProcess(where, { cwd: outside });

    const refusal = { content: [{ type: "text", text: `refused · the state root did not resolve from ${outside}; run resolve-state-workspace --path ${outside} to see why` }], isError: true };

    expect([
      await call("state_find", { text: "contract" }),
      await call("state_read", { stream: WORK }),
      await call("state_update", update, main),
      await call("state_stream", { action: "status", stream: WORK }),
    ]).toEqual([refusal, refusal, refusal, refusal]);
  });

  it("should leave isError unset for a stale write and a failed write, which are not refusals", async () => {
    const where = fixture();
    const { call } = await inProcess(where);
    const stale = await call("state_update", { stream: WORK, ops: [{ set: "@nextOwner", to: "generalist-engineer", expect: "nobody" }] }, main);

    chmodSync(work(where), 0o500);

    const failed = await call("state_update", { stream: WORK, ops: [{ set: "@nextOwner", to: "generalist-engineer" }] }, main);

    expect([stale.isError, failed.isError]).toEqual([undefined, undefined]);
    expect([stale.content[0]?.text, failed.content[0]?.text]).toEqual([expect.stringMatching(/^stale/), expect.stringMatching(/^write failed/)]);
  });

  it("should leave isError unset when the lease was lost", async () => {
    const where = fixture();
    const { call } = await inProcess(where);

    await call("state_stream", { action: "lease", op: "ensure", stream: WORK }, main);
    rmSync(join(work(where), "lease.json"));
    leaseElsewhere(where);

    const result = await call("state_stream", { action: "lease", op: "renew", stream: WORK }, main);

    expect([result.isError, result.content[0]?.text.split(" ")[0]]).toEqual([undefined, "lease_lost"]);
  });
});

// each case starts Bun and the state-root resolver, about 1.5 s alone; a full parallel run can triple that past the 5 s default
describe("cmd:state-mcp", { timeout: 30_000 }, () => {
  it("should list the four state tools after initialize", async () => {
    const { request } = await overStdio(fixture());

    const listed = await request("tools/list", {});

    expect((listed.result.tools as { name: string }[]).map((tool) => tool.name).sort()).toEqual(["state_find", "state_read", "state_stream", "state_update"]);
  });

  it("should answer a read with the engine's prose as one text item", async () => {
    const { call } = await overStdio(fixture());

    const result = await call("state_read", { stream: WORK, doc: "stream" });

    expect([result.isError, result.content.length, result.content[0]?.type]).toEqual([undefined, 1, "text"]);
    expect(result.content[0]?.text).toMatch(/^stream · phase: completed/);
  });

  it("should preview a main caller's update", async () => {
    const { call } = await overStdio(fixture());

    const result = await call("state_update", update, main);

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toMatch(/^dry run · would write · atlas-billing/);
  });

  it("should take only the record bound to the tool-use id the call arrives with", async () => {
    const { call } = await overStdio(fixture());

    const bound = await call("state_update", update, { ...main, toolUseId: "toolu_a" }, "toolu_a");
    const crossed = await call("state_update", update, { ...main, toolUseId: "toolu_b" }, "toolu_c");

    expect([bound.isError, crossed]).toEqual([undefined, { content: [{ type: "text", text: `refused · ${UNIDENTIFIED}` }], isError: true }]);
  });

  it("should still take a record by its arguments when the call carries no tool-use id", async () => {
    const { call } = await overStdio(fixture());

    expect((await call("state_update", update, { ...main, toolUseId: "toolu_a" })).isError).toBeUndefined();
  });

  it("should refuse the same update when the guard recorded no caller", async () => {
    const { call } = await overStdio(fixture());

    expect(await call("state_update", update)).toEqual({ content: [{ type: "text", text: `refused · ${UNIDENTIFIED}` }], isError: true });
  });

  it("should let a subagent write its own memory", async () => {
    const { call } = await overStdio(fixture());

    const result = await call("state_update", { agent: "tech-lead", ops: [{ set: "fact-versioned-imports.lastVerified", to: "2026-12-14" }] }, { role: "subagent", agent: "tech-lead", session: "session-a" });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toMatch(/^ok/);
  });

  it("should refuse a subagent's update to a stream", async () => {
    const { call } = await overStdio(fixture());

    const result = await call("state_update", update, { role: "subagent", agent: "tech-lead", session: "session-a" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/^refused · only the main agent writes/);
  });
});
