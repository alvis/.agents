import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { decodeDocument, entitiesOf } from "../state-codec.ts";
import { createStateTree, example, WORK } from "../state-codec/test-support.ts";
import { stateWriter } from "../state-transaction.ts";
import { newStreamSession, stateStream } from "./stream.ts";

import type { StateTree } from "../state-codec/test-support.ts";
import type { StateWriter } from "../state-transaction.ts";
import type { StreamDeps, StreamSession } from "./stream.ts";

const STATE = `works/${WORK}/state.mdcx`;
const APPROVALS = `works/${WORK}/approvals.mdcx`;
const REASON = "The billing provider has not opened its API";

/**
 * a parked retrospective of the fixture stream
 * @param completed when the work was set aside
 * @returns the retrospective's source
 */
function retrospectiveAt(completed: string): string {
  return example("retrospective")
    .replaceAll("state-lease", WORK)
    .replace("completed: 2026-12-01T09:00:00Z", `completed: ${completed}`)
    .replace("summary: Added the work-stream lease.", "summary: Set aside until the provider opens its API.\noutcome: parked");
}

const RETROSPECTIVE = retrospectiveAt("2026-12-01T09:00:00Z");
const FILED = `journals/essential/2026-12-01-${WORK}.mdcx`;

/**
 * a main-agent session on the real clock, which the lease-verified `state-write` judges leases by
 * @param root the state root
 * @param role who the harness says the session is
 * @returns the session
 */
function sessionOn(root: string, role: "main" | "subagent" = "main"): StreamSession {
  return newStreamSession(root, { runtime: "session-a", caller: role === "main" ? { role } : { role, agent: "tech-lead" } });
}

/**
 * the fixture stream in a live phase, with a named blocker that never stops a park
 * @param phase the live phase
 * @returns the tree
 */
function liveTree(phase = "working"): StateTree {
  const tree = createStateTree();
  const source = tree
    .read(STATE)
    .replace("phase: completed", `phase: ${phase}\nblockedOn: The billing provider's API`)
    .replace(/^:: state:completion .*\n(?: {2}.*\n)*/m, "");

  tree.write(STATE, source);

  return tree;
}

/**
 * records an approval decision on the stream root as it stands
 * @param tree the tree
 * @param options the node's state, its approver, its ref, and the checksum it names
 * @returns the node's ref
 */
function approvePark(tree: StateTree, options: { readonly state?: "approved" | "requested"; readonly approver?: string; readonly ref?: string; readonly hash?: string } = {}): string {
  const { state = "approved", approver = "owner", ref = "approval-park-1" } = options;
  const hash = options.hash ?? createHash("sha256").update(tree.read(STATE)).digest("hex");
  const decision =
    state === "approved"
      ? `decidedAt: 2026-12-14T09:00:00Z, scope: Park the stream, exceptions: []`
      : `requestedBy: ../../actors.mdcx#tech-lead, requestedAt: 2026-12-14T09:00:00Z, scope: Park the stream`;

  tree.write(APPROVALS, `${tree.read(APPROVALS)}\n:: state:approval {state: ${state}, subject: {uri: state.mdcx, hash: ${hash}}, approver: ../../actors.mdcx#${approver}, ${decision}} #${ref}\n`);

  return ref;
}

/**
 * decodes the archived stream root
 * @param tree the tree
 * @returns its phase and its parking node's attributes
 */
function parkedRoot(tree: StateTree): { readonly phase: unknown; readonly parking: unknown } {
  const path = `archive/${WORK}/state.mdcx`;
  const decoded = decodeDocument(tree.read(path), "stream", path);

  if (decoded.status !== "decoded") throw new Error(`${path} does not decode`);

  return { phase: (decoded.document.attributes as { phase?: unknown }).phase, parking: entitiesOf(decoded.document, "parking")[0]?.attributes };
}

/**
 * makes `archive/` a directory nothing can be moved into, restored once the test ends
 * @param root the state root
 */
function lockArchive(root: string): void {
  const archive = join(root, "archive");

  mkdirSync(archive);
  chmodSync(archive, 0o555);
  onTestFinished(() => chmodSync(archive, 0o755));
}

/**
 * every file under the state root with its bytes, except lease files, whose heartbeat every call renews
 * @param root the state root
 * @returns root-relative path → content
 */
function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);

      if (statSync(path).isDirectory()) walk(path);
      else if (name !== "lease.json") files[relative(root, path)] = readFileSync(path, "utf8");
    }
  };

  walk(root);

  return files;
}

/**
 * keeps the stream's lease as a server that is gone left it, its last heartbeat stale
 * @param root the state root, whose stream this session holds
 * @returns puts that lease in place, as a restart finds it
 */
function orphaned(root: string): () => void {
  const path = join(root, "works", WORK, "lease.json");
  const gone = Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
  const left = JSON.stringify({ ...(JSON.parse(readFileSync(path, "utf8")) as object), server_pid: gone, host: hostname(), heartbeat_epoch: Math.floor(Date.now() / 1000) - 120 });

  return () => writeFileSync(path, left);
}

/**
 * a writer that applies every operation to the tree until it reaches the given path, which it refuses with the given status
 * @param root the state root
 * @param refuse the path whose first write is refused
 * @param status how it is refused
 * @returns the deps carrying the writer
 */
function refusingAt(root: string, refuse: string, status: "lease_lost" | "failed"): StreamDeps {
  const writer: StateWriter = (operation) => {
    const path = join(root, operation.path);

    if ("remove" in operation) {
      rmSync(path, { force: true });

      return { status: "written" };
    }

    if (operation.path === refuse && operation.restore !== true) return { status, detail: "refused by the test writer" };

    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, operation.content);

    return { status: "written" };
  };

  return { writer: () => writer };
}

/**
 * the lease-verified writer, counting what it writes
 * @returns the deps and the paths written
 */
function counting(): { readonly deps: StreamDeps; readonly writes: string[] } {
  const writes: string[] = [];

  return {
    writes,
    deps: {
      writer: (work, token) => {
        const apply = stateWriter(work, token);

        return (operation) => {
          writes.push(operation.path);

          return apply(operation);
        };
      },
    },
  };
}

/**
 * parks the fixture stream on a fresh session, leaving it in `archive/` with its lease released
 * @param tree the tree, holding the stream live
 * @returns the approval the park recorded
 */
function parked(tree: StateTree): string {
  const session = sessionOn(tree.root);

  stateStream(session, { action: "open", stream: WORK });
  const approval = approvePark(tree);

  expect(stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }).status).toBe("ok");

  return approval;
}

/**
 * decodes the live stream root
 * @param tree the tree
 * @returns its phase and its parking node's attributes
 */
function liveRoot(tree: StateTree): { readonly phase: unknown; readonly parking: unknown } {
  const decoded = decodeDocument(tree.read(STATE), "stream", STATE);

  if (decoded.status !== "decoded") throw new Error(`${STATE} does not decode`);

  return { phase: (decoded.document.attributes as { phase?: unknown }).phase, parking: entitiesOf(decoded.document, "parking")[0]?.attributes };
}

/**
 * counts the unpark events the live journal holds
 * @param tree the tree
 * @returns how many events say `Unparked:`
 */
function unparkEvents(tree: StateTree): number {
  return tree.read(`works/${WORK}/state/journal.mdcx`).split("Unparked: ").length - 1;
}

describe("fn:stateStream park", { timeout: 90_000 }, () => {
  it("should take a free lease to park", () => {
    const tree = liveTree();

    approvePark(tree);

    expect(stateStream(sessionOn(tree.root), { action: "park", stream: WORK, reason: REASON, retrospective: RETROSPECTIVE }).status).toBe("ok");
    expect(existsSync(join(tree.root, "archive", WORK, "lease.json"))).toBe(false);
  });

  it.each<{ readonly stop: string; readonly refusal: string; readonly retrospective?: string; readonly deps?: (root: string) => StreamDeps }>([
    { stop: "a retrospective it cannot file", refusal: "nothing was written", retrospective: "# Untitled\n\nIt has no front matter.\n" },
    { stop: "a write that fails", refusal: "earlier writes were rolled back and nothing moved", deps: (root) => refusingAt(root, STATE, "failed") },
  ])("should keep the user's approval good when it takes its own lease back after a restart and is stopped by $stop", ({ refusal, retrospective = RETROSPECTIVE, deps }) => {
    const tree = liveTree();
    const park = (text: string, replaced?: StreamDeps) => stateStream(sessionOn(tree.root), { action: "park", stream: WORK, reason: REASON, retrospective: text }, replaced);

    stateStream(sessionOn(tree.root), { action: "open", stream: WORK });
    approvePark(tree);
    const restart = orphaned(tree.root);
    const before = snapshot(tree.root);

    restart();

    expect(park(retrospective, deps?.(tree.root)).text).toContain(refusal);
    expect(snapshot(tree.root)).toEqual(before);
    expect(existsSync(join(tree.root, "works", WORK, "lease.json"))).toBe(false);

    restart();

    const result = park(RETROSPECTIVE);

    expect(result.status, result.text).toBe("ok");
    expect(result.text.split("\n")[1]).toContain("took back this session's own lease after a server restart");
    expect(tree.read(`archive/${WORK}/state/journal.mdcx`)).toMatch(/eventType: lease[^\n]*took back this session's own lease/);
  });

  it("should park a blocked working stream in one transaction, move it to archive, and release the lease", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    const approval = approvePark(tree);

    const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });

    expect(result.status).toBe("ok");
    expect(result.text).toContain(`moved works/${WORK}/ to archive/${WORK}/`);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(false);
    expect(existsSync(join(tree.root, "archive", WORK, "lease.json"))).toBe(false);
    expect(session.open).toBeUndefined();

    expect(parkedRoot(tree)).toMatchObject({ phase: "parked", parking: { reason: REASON, from: "working", approval: `approvals.mdcx#${approval}` } });
    expect(readFileSync(join(tree.root, "archive", WORK, "state/journal.mdcx"), "utf8")).toContain(`Parked: ${REASON}`);
    expect(tree.read("overview.mdcx")).not.toContain(`#stream-${WORK}`);
    expect(tree.read(FILED)).toBe(RETROSPECTIVE);
    expect(tree.read("journals.mdcx")).toMatch(new RegExp(`outcome: parked.*#journal-2026-12-01-${WORK}`));
  });

  it("should answer a resend of a park that landed whole as done, writing nothing", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);
    stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });
    const parked = snapshot(tree.root);

    const resent = stateStream(session, { action: "park", stream: WORK, reason: REASON, retrospective: RETROSPECTIVE });

    expect(resent).toMatchObject({ status: "ok", text: `ok · ${WORK} is already parked in archive/${WORK}/; nothing was rewritten` });
    expect(snapshot(tree.root)).toEqual(parked);
  });

  it("should park a planned or reviewing stream, recording the phase it left", () => {
    for (const phase of ["planned", "reviewing"]) {
      const tree = liveTree(phase);
      const session = sessionOn(tree.root);

      stateStream(session, { action: "open", stream: WORK });
      approvePark(tree);

      expect(stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }).status).toBe("ok");
      expect(parkedRoot(tree).parking).toMatchObject({ from: phase });
    }
  });

  it("should refuse without the user's approval of the stream root at its current checksum, writing nothing", () => {
    const cases: Record<string, (tree: StateTree) => void> = {
      missing: () => undefined,
      stale: (tree) => {
        approvePark(tree, { hash: "0".repeat(64) });
      },
      requested: (tree) => {
        approvePark(tree, { state: "requested" });
      },
      "approved by an agent": (tree) => {
        approvePark(tree, { approver: "tech-lead" });
      },
    };

    for (const [name, arrange] of Object.entries(cases)) {
      const tree = liveTree();
      const session = sessionOn(tree.root);

      stateStream(session, { action: "open", stream: WORK });
      arrange(tree);
      const before = snapshot(tree.root);

      const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });

      expect(result.status, name).toBe("refused");
      expect(result.text, name).toContain("the user must approve parking first");
      expect(snapshot(tree.root), name).toEqual(before);
    }
  });

  it("should refuse a stream that is completed, writing nothing", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);
    const before = snapshot(tree.root);

    const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining("only a planned, working, or reviewing stream parks") });
    expect(snapshot(tree.root)).toEqual(before);
  });

  it("should leave every file as it was when a write of the transaction fails", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);
    const before = snapshot(tree.root);

    const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }, refusingAt(tree.root, STATE, "failed"));

    expect(result.status).toBe("failed");
    expect(result.text).toContain("nothing moved");
    expect(snapshot(tree.root)).toEqual(before);
  });

  it("should keep the stream in works/ and name the files written when the lease is lost mid-park", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);

    const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }, refusingAt(tree.root, "journals.mdcx", "lease_lost"));

    expect(result.status).toBe("lease_lost");
    expect(result.text).toContain(`wrote ${FILED}`);
    expect(existsSync(join(tree.root, "works", WORK, "state.mdcx"))).toBe(true);
    expect(existsSync(join(tree.root, "archive", WORK))).toBe(false);
  });

  it("should finish the move and the release without rewriting anything when resent after a crash before the move", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);
    const { deps, writes } = counting();

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);
    // an archive directory nothing may be moved into fails the move after the commit, as a crash between them would leave it
    lockArchive(tree.root);

    const crashed = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }, deps);

    expect(crashed.status).toBe("failed");
    expect(crashed.text).toContain("resend park");
    expect(tree.read(STATE)).toMatch(/^phase: parked$/m);

    chmodSync(join(tree.root, "archive"), 0o755);
    writes.length = 0;
    const committed = snapshot(tree.root);

    const resent = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }, deps);

    expect(resent.status).toBe("ok");
    expect(writes).toEqual([]);
    expect(existsSync(join(tree.root, "archive", WORK, "lease.json"))).toBe(false);
    expect(readFileSync(join(tree.root, "archive", WORK, "state.mdcx"), "utf8")).toBe(committed[STATE]);
  });

  it("should journal the park once when resent after the lease was lost before the root was written", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);

    const lost = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }, refusingAt(tree.root, STATE, "lease_lost"));

    expect(lost.status).toBe("lease_lost");
    expect(lost.text).toContain(`wrote works/${WORK}/state/journal.mdcx`);

    // a resend may word its reason differently; the interrupted park's event still counts
    const resent = stateStream(session, { action: "park", reason: `${REASON}, resent`, retrospective: RETROSPECTIVE });

    expect(resent.status).toBe("ok");
    expect(readFileSync(join(tree.root, "archive", WORK, "state/journal.mdcx"), "utf8").split("Parked: ")).toHaveLength(2);
  });

  it("should journal the park once when a restarted server takes its lease back to finish it", () => {
    const tree = liveTree();
    const park = (deps?: StreamDeps) => stateStream(sessionOn(tree.root), { action: "park", stream: WORK, reason: REASON, retrospective: RETROSPECTIVE }, deps);

    stateStream(sessionOn(tree.root), { action: "open", stream: WORK });
    approvePark(tree);
    const restart = orphaned(tree.root);

    restart();

    expect(park(refusingAt(tree.root, STATE, "lease_lost")).status).toBe("lease_lost");

    restart();

    const resent = park();

    expect(resent.status, resent.text).toBe("ok");
    expect(readFileSync(join(tree.root, "archive", WORK, "state/journal.mdcx"), "utf8").split("Parked: ")).toHaveLength(2);
  });

  it("should refuse to finish the move when the parking node's approval is not a human's approval of the root", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);
    const { deps, writes } = counting();

    stateStream(session, { action: "open", stream: WORK });
    const approval = approvePark(tree);
    lockArchive(tree.root);
    stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });
    chmodSync(join(tree.root, "archive"), 0o755);
    const requested = approvePark(tree, { state: "requested", ref: "approval-asked-1" });
    tree.write(STATE, tree.read(STATE).replace(`approval: approvals.mdcx#${approval}`, `approval: approvals.mdcx#${requested}`));

    const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }, deps);

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining(`approvals.mdcx#${requested} is not a human's approval of works/${WORK}/state.mdcx`) });
    expect(writes).toEqual([]);
    expect(existsSync(join(tree.root, "archive", WORK))).toBe(false);
  });

  it("should refuse to finish the move of a root that says parked without a parking node or a published retrospective", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    tree.write(STATE, tree.read(STATE).replace("phase: working", "phase: parked"));
    stateStream(session, { action: "lease", stream: WORK, op: "ensure" });
    const before = snapshot(tree.root);

    const result = stateStream(session, { action: "park", stream: WORK, reason: REASON, retrospective: RETROSPECTIVE });

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining("says parked, but its root records no parking node") });
    expect(snapshot(tree.root)).toEqual(before);
  });

  it("should finish the release when resent after a crash between the move and the release", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);
    lockArchive(tree.root);
    stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });
    chmodSync(join(tree.root, "archive"), 0o755);
    // the move landed and the process died before it released the lease
    renameSync(join(tree.root, "works", WORK), join(tree.root, "archive", WORK));
    const moved = snapshot(tree.root);

    const resent = stateStream(session, { action: "park", stream: WORK, reason: REASON, retrospective: RETROSPECTIVE });

    expect(resent.status).toBe("ok");
    expect(existsSync(join(tree.root, "archive", WORK, "lease.json"))).toBe(false);
    expect(snapshot(tree.root)).toEqual(moved);
  });

  it("should park a stream with an open finding, an open question, or an accepted decision", () => {
    const cases: Record<string, (tree: StateTree) => void> = {
      "open finding": (tree) => expect(tree.read(`works/${WORK}/reviews/correctness.mdcx`)).toMatch(/status: open/),
      "open question": (tree) => expect(tree.read(`works/${WORK}/state/unresolved.mdcx`)).toMatch(/^:: state:question \{(?:(?!resolvedAt).)*\} #q-1$/m),
      "accepted decision": (tree) => {
        const path = `works/${WORK}/decisions/zod-only.mdcx`;

        tree.write(path, tree.read(path).replace("status: superseded\nsupersededBy: zod-only.mdcx\n", "status: accepted\n"));
        expect(tree.read(path)).toMatch(/^status: accepted$/m);
      },
    };

    for (const [name, arrange] of Object.entries(cases)) {
      const tree = liveTree();
      const session = sessionOn(tree.root);

      arrange(tree);
      stateStream(session, { action: "open", stream: WORK });
      approvePark(tree);

      expect(stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }).status, name).toBe("ok");
    }
  });

  it("should refuse an occupied archive target without writing or moving", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    stateStream(session, { action: "open", stream: WORK });
    approvePark(tree);
    mkdirSync(join(tree.root, "archive", WORK), { recursive: true });
    const before = snapshot(tree.root);

    const result = stateStream(session, { action: "park", reason: REASON, retrospective: RETROSPECTIVE });

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining(`archive/${WORK} already exists`) });
    expect(snapshot(tree.root)).toEqual(before);
  });

  it("should park again a stream unparked since, replacing its parked retrospective's index entry", () => {
    const tree = liveTree();
    const first = sessionOn(tree.root);

    stateStream(first, { action: "open", stream: WORK });
    approvePark(tree);
    expect(stateStream(first, { action: "park", reason: REASON, retrospective: RETROSPECTIVE }).status).toBe("ok");

    // unparking returns the stream to works/ in the phase it left, without its parking receipt
    renameSync(join(tree.root, "archive", WORK), join(tree.root, "works", WORK));
    tree.write(STATE, tree.read(STATE).replace("phase: parked", "phase: working").replace(/^:: state:parking .*\n/m, ""));
    const second = sessionOn(tree.root);

    stateStream(second, { action: "lease", stream: WORK, op: "ensure" });
    approvePark(tree, { ref: "approval-park-2" });

    const later = retrospectiveAt("2026-12-10T09:00:00Z");
    const result = stateStream(second, { action: "park", stream: WORK, reason: REASON, retrospective: later });

    expect(result.status).toBe("ok");
    expect(tree.read(`journals/essential/2026-12-10-${WORK}.mdcx`)).toBe(later);
    expect(tree.read("journals.mdcx")).toContain(`#journal-2026-12-10-${WORK}`);
    expect(tree.read("journals.mdcx")).not.toContain(`#journal-2026-12-01-${WORK}`);
    expect(parkedRoot(tree).parking).toMatchObject({ approval: "approvals.mdcx#approval-park-2" });
  });

  it("should refuse a call missing its reason or retrospective, or sending a retrospective of one line", () => {
    const tree = liveTree();
    const session = sessionOn(tree.root);

    expect(stateStream(session, { action: "park", stream: WORK, retrospective: RETROSPECTIVE }).text).toBe("refused · park needs reason: why the stream is set aside");
    expect(stateStream(session, { action: "park", stream: WORK, reason: REASON }).text).toBe("refused · park needs retrospective: the parked retrospective's text, or the absolute path of the file holding it");
    expect(stateStream(session, { action: "park", stream: WORK, reason: REASON, retrospective: "one line" }).text).toContain("retrospective is one line, not a retrospective");
    expect(stateStream(session, { action: "park", stream: "no-such", reason: REASON, retrospective: RETROSPECTIVE }).status).toBe("not_found");
  });

  it("should refuse a subagent session, which only the main agent's lease may serve", () => {
    const tree = liveTree();
    const before = snapshot(tree.root);

    expect(stateStream(sessionOn(tree.root, "subagent"), { action: "park", stream: WORK, reason: REASON, retrospective: RETROSPECTIVE })).toEqual({
      status: "refused",
      text: "refused · 'park' writes state, which only the main agent's session may do; return the result to the main agent",
    });
    expect(snapshot(tree.root)).toEqual(before);
  });
});

describe("fn:stateStream unpark", { timeout: 90_000 }, () => {
  it("should point open, resume, and status at unpark for a parked id instead of a new Work ID", () => {
    const tree = liveTree();

    parked(tree);
    const session = sessionOn(tree.root);

    expect(stateStream(session, { action: "open", stream: WORK })).toEqual({ status: "refused", text: `refused · ${WORK} is parked in archive/; bring it back with state_stream unpark, since a Work ID is never reused` });
    expect(stateStream(session, { action: "resume", stream: WORK })).toEqual({ status: "not_found", text: `not_found · ${WORK} is parked in archive/; bring it back with state_stream unpark` });
    expect(stateStream(session, { action: "status", stream: WORK })).toEqual({ status: "not_found", text: `not_found · ${WORK} is parked in archive/; bring it back with state_stream unpark` });
    expect(stateStream(session, { action: "resume", stream: "no-such" }).text).toBe("not_found · no stream no-such; open it first");
  });

  it("should bring a parked stream back to works/ in the phase it left, in one transaction, holding the lease", () => {
    for (const phase of ["planned", "working", "reviewing"]) {
      const tree = liveTree(phase);

      parked(tree);
      const retrospective = tree.read(FILED);
      const index = tree.read("journals.mdcx");
      const session = sessionOn(tree.root);

      const result = stateStream(session, { action: "unpark", stream: WORK });

      expect(result.status, phase).toBe("ok");
      expect(result.text, phase).toContain(`moved archive/${WORK}/ to works/${WORK}/`);
      expect(existsSync(join(tree.root, "archive", WORK)), phase).toBe(false);
      expect(liveRoot(tree), phase).toEqual({ phase, parking: undefined });
      expect(unparkEvents(tree), phase).toBe(1);
      expect(tree.read(`works/${WORK}/state/journal.mdcx`), phase).toContain(`Parked: ${REASON}`);
      expect(tree.read("overview.mdcx"), phase).toMatch(new RegExp(`phase: ${phase}.*#stream-${WORK}\\b`));
      expect(tree.read("overview.mdcx"), phase).toContain(`state: works/${WORK}/state.mdcx`);
      expect(JSON.parse(tree.read(`works/${WORK}/lease.json`)), phase).toMatchObject({ owner_session: "session-a" });
      expect(session.open, phase).toBe(WORK);
      // the parked retrospective stays as the history of the park; a later completion replaces it
      expect(tree.read(FILED), phase).toBe(retrospective);
      expect(tree.read("journals.mdcx"), phase).toBe(index);
    }
  });

  it("should restore the blocker and the next action the parked root carries on the overview row, deriving a next action when it has none", () => {
    const tree = liveTree();

    parked(tree);
    expect(stateStream(sessionOn(tree.root), { action: "unpark", stream: WORK }).status).toBe("ok");

    expect(liveRoot(tree).phase).toBe("working");
    expect(tree.read("overview.mdcx")).toMatch(new RegExp(`blockedOn: The billing provider's API.*nextAction: Publish the contract pull request\\..*#stream-${WORK}\\b`));

    const bare = liveTree();

    parked(bare);
    const path = `archive/${WORK}/state.mdcx`;

    bare.write(path, bare.read(path).replace(/^nextAction: .*\n/m, ""));
    expect(stateStream(sessionOn(bare.root), { action: "unpark", stream: WORK }).status).toBe("ok");
    expect(bare.read("overview.mdcx")).toMatch(new RegExp(`nextAction: Continue the working work that was parked.*#stream-${WORK}\\b`));
  });

  it("should let a stream park again once unparked, through the tools alone", () => {
    const tree = liveTree();

    parked(tree);
    const session = sessionOn(tree.root);

    expect(stateStream(session, { action: "unpark", stream: WORK }).status).toBe("ok");
    approvePark(tree, { ref: "approval-park-2" });

    const later = retrospectiveAt("2026-12-10T09:00:00Z");
    const result = stateStream(session, { action: "park", reason: REASON, retrospective: later });

    expect(result.status).toBe("ok");
    expect(parkedRoot(tree)).toMatchObject({ phase: "parked", parking: { from: "working", approval: "approvals.mdcx#approval-park-2" } });
    expect(tree.read("journals.mdcx")).toContain(`#journal-2026-12-10-${WORK}`);
  });

  it("should refuse a landed archive, which only a parked stream leaves, writing nothing", () => {
    const tree = createStateTree();
    const session = sessionOn(tree.root);

    mkdirSync(join(tree.root, "archive"));
    renameSync(join(tree.root, "works", WORK), join(tree.root, "archive", WORK));
    const before = snapshot(tree.root);
    const { deps, writes } = counting();

    const result = stateStream(session, { action: "unpark", stream: WORK }, deps);

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining("only a parked stream unparks") });
    expect(result.text).toContain("is completed");
    expect(writes).toEqual([]);
    expect(snapshot(tree.root)).toEqual(before);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(false);
  });

  it("should refuse a parked root that records no parking node, writing nothing", () => {
    const tree = liveTree();

    parked(tree);
    const path = `archive/${WORK}/state.mdcx`;

    tree.write(path, tree.read(path).replace(/^:: state:parking .*\n/m, ""));
    const before = snapshot(tree.root);

    const result = stateStream(sessionOn(tree.root), { action: "unpark", stream: WORK });

    expect(result).toMatchObject({ status: "refused", text: expect.stringContaining("records no parking node") });
    expect(snapshot(tree.root)).toEqual(before);
    expect(existsSync(join(tree.root, "works", WORK))).toBe(false);
  });

  it("should report a stream no archive holds as not found", () => {
    const tree = liveTree();
    const before = snapshot(tree.root);

    expect(stateStream(sessionOn(tree.root), { action: "unpark", stream: "no-such" }).status).toBe("not_found");
    expect(snapshot(tree.root)).toEqual(before);
  });

  it("should refuse an occupied works/ target without writing or moving", () => {
    const cases: Record<string, (tree: StateTree) => void> = {
      "a stray file": (tree) => {
        mkdirSync(join(tree.root, "works", WORK), { recursive: true });
        writeFileSync(join(tree.root, "works", WORK, "note.txt"), "left behind");
      },
      "a live stream": (tree) => {
        mkdirSync(join(tree.root, "works", WORK), { recursive: true });
        tree.write(STATE, tree.read(`archive/${WORK}/state.mdcx`).replace("phase: parked", "phase: working").replace(/^:: state:parking .*\n/m, ""));
      },
    };

    for (const [name, arrange] of Object.entries(cases)) {
      const tree = liveTree();

      parked(tree);
      arrange(tree);
      const before = snapshot(tree.root);
      const { deps, writes } = counting();

      const result = stateStream(sessionOn(tree.root), { action: "unpark", stream: WORK }, deps);

      expect(result, name).toMatchObject({ status: "refused", text: expect.stringContaining(`works/${WORK} already exists`) });
      expect(writes, name).toEqual([]);
      expect(snapshot(tree.root), name).toEqual(before);
      expect(existsSync(join(tree.root, "archive", WORK, "state.mdcx")), name).toBe(true);
    }
  });

  it("should finish the transaction when resent after a crash between the move and the transaction", () => {
    const tree = liveTree();

    parked(tree);
    // the move landed and the process died before the transaction
    renameSync(join(tree.root, "archive", WORK), join(tree.root, "works", WORK));
    expect(liveRoot(tree).phase).toBe("parked");

    const resent = stateStream(sessionOn(tree.root), { action: "unpark", stream: WORK });

    expect(resent.status).toBe("ok");
    expect(liveRoot(tree)).toEqual({ phase: "working", parking: undefined });
    expect(unparkEvents(tree)).toBe(1);
    expect(tree.read("overview.mdcx")).toMatch(new RegExp(`#stream-${WORK}\\b`));
    expect(existsSync(join(tree.root, "archive", WORK))).toBe(false);
    expect(JSON.parse(tree.read(`works/${WORK}/lease.json`))).toMatchObject({ owner_session: "session-a" });
  });

  it("should journal the unpark once when resent after the lease was lost before the root was written", () => {
    const tree = liveTree();

    parked(tree);
    const session = sessionOn(tree.root);

    const lost = stateStream(session, { action: "unpark", stream: WORK }, refusingAt(tree.root, STATE, "lease_lost"));

    expect(lost.status).toBe("lease_lost");
    expect(lost.text).toContain(`wrote works/${WORK}/state/journal.mdcx`);
    expect(lost.text).toContain("resend unpark");
    expect(liveRoot(tree).phase).toBe("parked");
    expect(existsSync(join(tree.root, "archive", WORK))).toBe(false);
    expect(unparkEvents(tree)).toBe(1);

    const resent = stateStream(session, { action: "unpark", stream: WORK });

    expect(resent.status).toBe("ok");
    expect(liveRoot(tree)).toEqual({ phase: "working", parking: undefined });
    expect(unparkEvents(tree)).toBe(1);
  });

  it("should leave the stream parked in works/ when a write of the transaction fails, and finish on a resend", () => {
    const tree = liveTree();

    parked(tree);
    const session = sessionOn(tree.root);

    const result = stateStream(session, { action: "unpark", stream: WORK }, refusingAt(tree.root, STATE, "failed"));

    expect(result.status).toBe("failed");
    expect(result.text).toContain("resend unpark");
    expect(liveRoot(tree).phase).toBe("parked");
    expect(unparkEvents(tree)).toBe(0);

    expect(stateStream(session, { action: "unpark", stream: WORK }).status).toBe("ok");
    expect(liveRoot(tree).phase).toBe("working");
  });

  it("should refuse a subagent session, which only the main agent's lease may serve", () => {
    const tree = liveTree();

    parked(tree);
    const before = snapshot(tree.root);

    expect(stateStream(sessionOn(tree.root, "subagent"), { action: "unpark", stream: WORK })).toEqual({
      status: "refused",
      text: "refused · 'unpark' writes state, which only the main agent's session may do; return the result to the main agent",
    });
    expect(snapshot(tree.root)).toEqual(before);
  });
});
