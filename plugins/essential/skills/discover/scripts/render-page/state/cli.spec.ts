import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { encodeDocument } from "../../../../../scripts/state-codec.ts";
import { main } from "./cli.ts";
import {
  fixture,
  temporaryDirectory,
} from "../../test-support.ts";

import type { Phase } from "../../../../../scripts/state-model.ts";
import type { PageData } from "../types.ts";

/** the moment every case below is read at. */
const NOW = new Date("2026-08-29T12:00:00Z");

/**
 * creates an empty tree, removed when the test ends, and listens to stderr
 * @returns the tree, and everything the command writes to stderr
 */
async function openTree(): Promise<{ root: string; said: string[] }> {
  const root = await temporaryDirectory();
  const said: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...parts) => void said.push(parts.join(" ")));

  return { root, said };
}

/**
 * writes one workstream's link-free root registry below the tree
 * @param root the tree
 * @param at the stream directory, relative to the tree
 * @param phase the lifecycle phase it reports
 */
async function stream(root: string, at: string, phase: Phase): Promise<void> {
  await fixture(
    root,
    `${at}/state.mdcx`,
    encodeDocument("stream", {
      attributes: {
        schema: "essential.state/v1",
        workId: at.split("/").at(-1)!,
        role: "root",
        phase,
        stateRevision: 1,
        planRevision: 1,
        writtenUnder: "afc05d67",
        syncState: "Synced.",
        reviewState: "Not started.",
        updated: "2026-08-29T09:00:00Z",
      },
      blocks: [],
    }),
  );
}

describe("fn:main", () => {
  it("should write page data an ordinary render can read", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");
    const out = join(root, "boards", "state.json");

    expect(await main([join(root, "state"), "-o", out], NOW)).toBe(0);

    const data = JSON.parse(await readFile(out, "utf8")) as PageData;
    expect(data.kind).toBe("project-state");
    expect(data.masthead.meta).toContainEqual({
      label: "Read at",
      value: "2026-08-29 12:00Z",
    });
  });

  it("should say what it read and what it set aside", async () => {
    const { root, said } = await openTree();
    await stream(root, "state/works/alpha", "working");
    await fixture(root, "state/works/hollow/notes.md", "nothing\n");

    await main([join(root, "state"), "-o", join(root, "out.json")], NOW);

    expect(said).toStrictEqual([
      "state/cli.ts: read 1 live stream, set aside 1",
    ]);
  });

  it("should draw the board and exit 0 when only some streams are legacy", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");
    await fixture(root, "state/works/old/state.md", "# Work state\n");
    const out = join(root, "out.json");

    expect(await main([join(root, "state"), "-o", out], NOW)).toBe(0);
    await expect(readFile(out, "utf8")).resolves.toContain("project-state");
  });

  it("should write the board and exit 0 when every stream is legacy", async () => {
    const { root } = await openTree();
    await fixture(root, "state/works/old/state.md", "# Work state\n\n- Phase: `working`\n");
    const out = join(root, "out.json");

    expect(await main([join(root, "state"), "-o", out], NOW)).toBe(0);
    await expect(readFile(out, "utf8")).resolves.toContain("project-state");
  });

  it("should list legacy state at the state root and exit 0", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");
    await fixture(root, "state/overview.md", "# Overview\n");
    const out = join(root, "out.json");

    expect(await main([join(root, "state"), "-o", out], NOW)).toBe(0);
    await expect(readFile(out, "utf8")).resolves.toContain("overview.md");
  });

  it("should refuse a run with no output path, and print how to give one", async () => {
    const { root, said } = await openTree();
    expect(await main([join(root, "state")], NOW)).toBe(2);
    expect(said.at(-1)).toMatch(/^usage: [\s\S]*state\/cli\.ts: error: missing the -o <board\.json> flag$/u);
  });

  it("should refuse an output flag that swallowed the next flag", async () => {
    const { root, said } = await openTree();
    expect(await main([join(root, "state"), "-o"], NOW)).toBe(2);
    expect(said.join("\n")).toContain(
      'state/cli.ts: error: -o needs an output path, received ""',
    );
  });

  it("should refuse more than one tree, saying how many it was given", async () => {
    const { root, said } = await openTree();
    expect(await main(["one", "two", "-o", join(root, "out.json")], NOW)).toBe(2);
    expect(said.join("\n")).toContain(
      "state/cli.ts: error: expected exactly one state directory, received 2",
    );
  });

  it("should refuse a directory that is not a state tree, naming what it wanted", async () => {
    const { root, said } = await openTree();
    expect(await main([root, "-o", join(root, "out.json")], NOW)).toBe(1);
    expect(said.join("\n")).toMatch(/^state\/cli\.ts: error: /);
    expect(said.join("\n")).toContain(join(root, "works"));
  });
});

describe("the kanban flag", () => {
  /** a lease the session "me" holds on alpha, running past the read time. */
  const LEASE = JSON.stringify({
    owner_session: "me",
    expires_at_epoch: NOW.getTime() / 1000 + 600,
  });

  /**
   * runs the command and reads back the board it wrote
   * @param root the tree it reads
   * @param flags the flags after the tree
   * @param env the environment it runs with
   * @returns the exit code and the board's title
   */
  async function run(
    root: string,
    flags: string[],
    env: Record<string, string | undefined> = {},
  ): Promise<[number, string]> {
    const out = join(root, "status.json");
    const code = await main([join(root, "state"), ...flags, "-o", out], NOW, env);
    const data = code
      ? undefined
      : (JSON.parse(await readFile(out, "utf8")) as PageData);

    return [code, data?.title ?? ""];
  }

  it("should draw every stream when no lease names this session", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");
    await fixture(root, "state/works/alpha/lease.json", LEASE);

    expect(await run(root, ["--kanban", "--session", "someone-else"])).toEqual([
      0,
      "Status",
    ]);
  });

  it("should draw the stream whose lease names this session", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");
    await stream(root, "state/works/beta", "working");
    await fixture(root, "state/works/alpha/lease.json", LEASE);

    expect(await run(root, ["--kanban", "--session", "me"])).toEqual([
      0,
      "Status: alpha",
    ]);
  });

  it("should look for the session in the environment when none is given", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");
    await fixture(root, "state/works/alpha/lease.json", LEASE);

    expect(await run(root, ["--kanban"], { CLAUDE_SESSION_ID: "me" })).toEqual([
      0,
      "Status: alpha",
    ]);
  });

  it("should refuse a named stream that is not live", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");

    expect((await run(root, ["--kanban", "--stream", "gamma"]))[0]).toBe(1);
  });

  it("should refuse a stream or session flag without the kanban flag", async () => {
    const { root } = await openTree();
    await stream(root, "state/works/alpha", "working");

    expect((await run(root, ["--stream", "alpha"]))[0]).toBe(2);
    expect((await run(root, ["--session", "me"]))[0]).toBe(2);
  });

  it("should refuse a stream flag that swallowed the next flag", async () => {
    const { root } = await openTree();
    expect((await run(root, ["--kanban", "--stream"]))[0]).toBe(2);
  });
});
