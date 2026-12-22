import { readdirSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Requests } from "./requests.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "request-"));
  roots.push(root);
  mkdirSync(join(root, "works/demo"), { recursive: true });
  const state = "works/demo/state.mdcx";
  const journal = "works/demo/journal.mdcx";
  const write = (path: string) => writeFileSync(join(root, path), "new");
  const requests = new Requests();
  const input = { stream: "demo", ops: [{ start: "task-REL01" }] };
  let calls = 0;
  const run = (fault: string, id?: string) =>
    requests.run(root, "owner", input, id, (_, stage) => {
      calls++;
      stage(
        new Map([
          [state, "new"],
          [journal, "new"],
        ]),
      );
      if (fault === "blocked") return { text: "", status: { code: "lease_lost", effect: "unchanged" } };
      if (fault !== "before") write(journal);
      if (fault === "after") write(state);
      throw new Error("interrupted");
    });
  return { root, input, run, calls: () => calls, change: () => write(state) };
}

describe("transaction replay", () => {
  it.each([false, true])("should serialize keyed lease retries and checks original inputs, changed=%s", changed => {
    const { root, input, change } = fixture();
    const key = { directory: join(root, "receipts"), id: crypto.randomUUID(), args: input };
    let calls = 0;
    let concurrent: unknown;
    function send() {
      return new Requests().run(root, "owner", input, undefined, (_, stage) => {
        calls++;
        stage(new Map([["works/demo/state.mdcx", "new"]]));
        if (calls === 1) return { text: "", status: { code: "lease_lost", effect: "unchanged" } };
        concurrent = send().status;
        change();
        return { text: "", status: { code: "ok", effect: "committed" } };
      }, key);
    }
    expect(send().status.effect).toBe("unchanged");
    if (changed) change();
    expect(send().status.effect).toBe(changed ? "unchanged" : "committed");
    if (!changed) expect(concurrent).toMatchObject({ code: "reconcile", effect: "unknown" });
    const path = join(key.directory, readdirSync(key.directory)[0]);
    writeFileSync(path, readFileSync(path, "utf8").slice(0, -1));
    expect(send().status).toMatchObject({ code: "reconcile", effect: "unknown" });
    expect(calls).toBe(changed ? 1 : 2);
  });

  it("should reconcile an evicted local request even when no durable receipt exists", () => {
    const { run } = fixture();
    const id = run("blocked").status.requestId as string;
    // Fill the entire 32-entry replay window after the first request.
    for (let index = 0; index < 32; index++) run("blocked");
    expect(run("blocked", id).status).toMatchObject({ code: "reconcile", effect: "unknown" });
  });

  it("should reserve a key before writing and never repeats a partial transaction", () => {
    const { root, input } = fixture();
    const directory = join(root, "receipts");
    const key = { directory, id: crypto.randomUUID(), args: input };
    let calls = 0;
    function send() {
      return new Requests().run(root, "private-session", input, undefined, (_, stage) => {
        calls++;
        // the receipt alone claims a fresh key, with no lock beside it, and its header is not yet durable
        expect(readdirSync(directory).map((name) => readFileSync(join(directory, name), "utf8"))).toEqual([""]);
        expect(send().status.code).toBe("reconcile");
        stage(new Map([["works/demo/state.mdcx", "private content"], ["works/demo/journal.mdcx", "private event"]]));
        writeFileSync(join(root, "works/demo/journal.mdcx"), "private event");
        throw new Error("lost lease");
      }, key);
    }
    expect(send().status.code).toBe("reconcile");
    expect(send().status.code).toBe("reconcile");
    expect(calls).toBe(1);
    const proof = readFileSync(join(directory, readdirSync(directory)[0]), "utf8");
    expect(proof).not.toMatch(/private|task-REL01/);
    expect(proof).not.toContain(key.id);
  });

  it.each(["before", "during", "after"])("should reconcile an interruption %s commit without repeating it", (fault) => {
    const { run, calls } = fixture();
    const result = run(fault);
    const id = result.status.requestId as string;
    expect(id).toBeTruthy();
    expect(run(fault, id).status.code).toBe(fault === "after" ? "already_committed" : "reconcile");
    expect(calls()).toBe(1);
  });

  it.each([false, true])("should allow one lease retry only at the original revision, changed=%s", (changed) => {
    const { run, calls, change } = fixture();
    const id = run("blocked").status.requestId as string;
    if (changed) change();
    run("blocked", id);
    expect(run("blocked", id).status.code).toBe("reconcile");
    expect(calls()).toBe(changed ? 1 : 2);
  });
});
