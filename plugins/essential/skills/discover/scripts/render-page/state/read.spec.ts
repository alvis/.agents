import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encodeDocument } from "../../../../../scripts/state-codec.ts";
import {
  APPLE_DOUBLE,
  createStateTree,
  edit,
  example,
  WORK,
} from "../../../../../scripts/state-codec/test-support.ts";
import { readTree } from "./read.ts";
import {
  fixture,
  removeDirectory,
  temporaryDirectory,
} from "../../test-support.ts";

import type { Phase } from "../../../../../scripts/state-model.ts";

/** the moment every case below is read at. */
const NOW = new Date("2026-12-06T12:00:00Z");

/** the tree each case builds its fixtures under. */
let root: string;

/**
 * encodes a link-free root registry the codec accepts
 * @param workId the Work ID it records
 * @param phase the lifecycle phase it reports
 * @param updated when it says it was last written
 * @returns the MDCX source
 */
function registry(workId: string, phase: Phase, updated = "2026-12-06T09:00:00Z"): string {
  return encodeDocument("stream", {
    attributes: {
      schema: "essential.state/v1",
      workId,
      role: "root",
      phase,
      stateRevision: 1,
      planRevision: 1,
      writtenUnder: "afc05d67",
      syncState: "Synced.",
      reviewState: "Not started.",
      updated,
    },
    blocks: [],
  });
}

/**
 * writes one workstream's root registry
 * @param at the stream directory, relative to the tree
 * @param phase the lifecycle phase it reports
 * @param updated when it says it was last written
 * @returns the file's path
 */
async function stream(at: string, phase: Phase, updated?: string): Promise<string> {
  return fixture(root, `${at}/state.mdcx`, registry(at.split("/").at(-1)!, phase, updated));
}

beforeEach(async () => {
  root = await temporaryDirectory();
  // the home state root is `~/.agents/states`, so the fixture home is the temp root
  vi.stubEnv("HOME", root);
});

afterEach(async () => {
  await removeDirectory(root);
});

describe("fn:readTree", () => {
  it("should name the project by its key under the home state root", async () => {
    const stateRoot = ".agents/states/GitHub.com/Some Org/Some.Project";
    await stream(`${stateRoot}/works/one`, "working");

    const tree = await readTree(join(root, stateRoot), NOW);

    // a slug, because the name becomes the board's id and the storage key
    // beneath it, and neither is a place for a space or a leading dot
    expect(tree.project).toBe("github-com-some-org-some-project");
  });

  it("should tell apart one repository name on two hosts", async () => {
    const named = [];
    for (const host of ["github.com", "gitlab.com"]) {
      const stateRoot = `.agents/states/${host}/alvis/presetter`;
      await stream(`${stateRoot}/works/one`, "working");
      named.push((await readTree(join(root, stateRoot), NOW)).project);
    }

    expect(named).toStrictEqual([
      "github-com-alvis-presetter",
      "gitlab-com-alvis-presetter",
    ]);
  });

  it("should not treat a repository's own .agents/states folder as the home state root", async () => {
    const stateRoot = "repos/.agents/states/github.com/alvis/presetter";
    await stream(`${stateRoot}/works/one`, "working");

    expect((await readTree(join(root, stateRoot), NOW)).project).toBe("presetter");
  });

  it("should name a tree outside the home layout by its own folder", async () => {
    await stream("Plain Tree/works/one", "working");

    expect((await readTree(join(root, "Plain Tree"), NOW)).project).toBe("plain-tree");
  });

  it("should read a stream whose registry links into the rest of its graph", () => {
    const tree = createStateTree();

    return expect(readTree(tree.root, NOW)).resolves.toMatchObject({
      streams: [{ id: WORK, phase: "completed", tasks: [{ id: "task-LFE" }, { id: "task-JSN" }] }],
      excluded: [],
    });
  });

  it("should validate a stream's history document yet draw no row or task from it", () => {
    const tree = createStateTree();
    tree.write(`works/${WORK}/legacy/journal.mdcx`, example("history"));

    return expect(readTree(tree.root, NOW)).resolves.toMatchObject({
      streams: [{ id: WORK, tasks: [{ id: "task-LFE" }, { id: "task-JSN" }] }],
      excluded: [],
      flagged: [],
    });
  });

  it("should read every live workstream, in a fixed order", async () => {
    await stream("works/zulu", "working");
    await stream("works/alpha", "reviewing");

    const tree = await readTree(root, NOW);

    // sorted rather than left to the filesystem, because a board built twice
    // from one tree has to be the same board
    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["alpha", "zulu"]);
    expect(tree.excluded).toStrictEqual([]);
  });

  it("should never look in the archive, whatever it holds", async () => {
    await stream("works/live", "working");
    await stream("archive/retired", "working");
    await fixture(root, "archive/legacy/state.md", "# Work state\n");

    const tree = await readTree(root, NOW);

    // exclusion by location alone: there is no name matched and no flag read,
    // so there is no rule here that could be written wrongly
    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["live"]);
    expect(tree.excluded).toStrictEqual([]);
  });

  it("should keep a finished stream that was touched inside the window", async () => {
    await stream("works/just-done", "completed", "2026-12-03T12:00:00Z");

    expect((await readTree(root, NOW)).streams.map(({ id }) => id)).toStrictEqual(["just-done"]);
  });

  it("should set aside a finished stream nobody has touched for three days", async () => {
    await stream("works/long-done", "completed", "2026-12-03T11:59:00Z");

    const tree = await readTree(root, NOW);

    expect(tree.streams).toStrictEqual([]);
    expect(tree.excluded).toMatchObject([{ id: "long-done", issues: [] }]);
  });

  it("should keep an unfinished stream however old it is", async () => {
    await stream("works/stalled", "working", "2026-01-01T00:00:00Z");

    expect((await readTree(root, NOW)).streams.map(({ id }) => id)).toStrictEqual(["stalled"]);
  });

  it("should set aside a legacy state.md as needing migration, and still read the rest", async () => {
    await stream("works/live", "working");
    await fixture(root, "works/old/state.md", "# Work state\n\n- Phase: `working`\n");

    const tree = await readTree(root, NOW);

    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["live"]);
    expect(tree.excluded).toMatchObject([
      { id: "old", issues: [{ code: "migration_required", path: "works/old/state.md" }] },
    ]);
  });

  it("should set aside a registry the codec refuses, with the codec's issue", async () => {
    await fixture(
      root,
      "works/broken/state.mdcx",
      edit("stream", "phase: completed", "phase: paused").replace(`workId: ${WORK}`, "workId: broken"),
    );

    const [excluded] = (await readTree(root, NOW)).excluded;

    expect(excluded).toMatchObject({ id: "broken", issues: [{ code: "schema_violation" }] });
  });

  it("should draw a registry whose links dangle and flag its issues", async () => {
    // the example registry links its goal and decisions, which this directory lacks
    await fixture(root, "works/orphan/state.mdcx", edit("stream", `workId: ${WORK}`, "workId: orphan"));

    const tree = await readTree(root, NOW);

    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["orphan"]);
    expect(tree.excluded).toStrictEqual([]);
    expect(tree.flagged.map(({ id }) => id)).toStrictEqual(["orphan"]);
    expect(new Set(tree.flagged[0]!.issues.map(({ code }) => code))).toStrictEqual(
      new Set(["graph_violation"]),
    );
  });

  it("should flag a stream document nothing links to", () => {
    // the root never links its review roll-up, so only reading the whole stream finds the drift
    const tree = createStateTree();
    tree.write(
      `works/${WORK}/reviews/correctness.mdcx`,
      `${example("review-area")}\n:: state:finding {severity: P2, status: open, summary: Another finding} #finding-another\n`,
    );

    return expect(readTree(tree.root, NOW)).resolves.toMatchObject({
      streams: [{ id: WORK }],
      flagged: [
        { id: WORK, issues: [{ code: "invariant_violation", path: `works/${WORK}/review.mdcx` }] },
      ],
    });
  });

  it("should draw a stream beside a legacy document and report it as needing migration", async () => {
    await stream("works/live", "working");
    await fixture(root, "works/live/state/plan.md", "# Plan\n");

    const tree = await readTree(root, NOW);

    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["live"]);
    expect(tree.flagged).toMatchObject([
      { id: "live", issues: [{ code: "migration_required", path: "works/live/state/plan.md" }] },
    ]);
  });

  it("should report legacy state at the state root", async () => {
    await stream("works/live", "working");
    await fixture(root, "backlogs.md", "# Backlogs\n");

    expect((await readTree(root, NOW)).legacy).toMatchObject([
      { code: "migration_required", path: "backlogs.md" },
    ]);
  });

  it("should not follow a state.mdcx linked into the archive", async () => {
    // the board states its own exclusion as a fact — that it never looks in the
    // directory archived streams are in — and following a link would make that
    // untrue while filing the archived work under a live directory's name
    await stream("works/live", "working");
    const archived = await stream("archive/retired", "working");
    await mkdir(join(root, "works", "borrowed"), { recursive: true });
    await symlink(archived, join(root, "works", "borrowed", "state.mdcx"));

    const tree = await readTree(root, NOW);

    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["live"]);
    expect(tree.excluded).toMatchObject([
      { id: "borrowed", issues: [{ code: "graph_violation", path: "works/borrowed/state.mdcx" }] },
    ]);
  });

  it("should set aside a child mirror sitting where a root registry belongs", async () => {
    await fixture(
      root,
      "works/mirror/state.mdcx",
      encodeDocument("stream", {
        attributes: {
          schema: "essential.state/v1",
          workId: "mirror",
          role: "child",
          parentTask: "task-LFE",
          stateRevision: 1,
          updated: "2026-12-06T09:00:00Z",
        },
        blocks: [],
      }),
    );

    const tree = await readTree(root, NOW);

    expect(tree.streams).toStrictEqual([]);
    expect(tree.excluded).toMatchObject([{ id: "mirror", issues: [] }]);
  });

  it("should say which directory held no state file", async () => {
    await stream("works/real", "working");
    await fixture(root, "works/hollow/notes.md", "not a state file\n");

    const tree = await readTree(root, NOW);

    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["real"]);
    expect(tree.excluded).toMatchObject([
      { id: "hollow", issues: [{ code: "graph_violation", path: "works/hollow/state.mdcx" }] },
    ]);
  });

  it("should ignore a loose file sitting beside the workstreams", async () => {
    await stream("works/real", "working");
    await fixture(root, "works/README.md", "# not a workstream\n");

    const tree = await readTree(root, NOW);

    expect(tree.streams.map(({ id }) => id)).toStrictEqual(["real"]);
    expect(tree.excluded).toStrictEqual([]);
  });

  it("should ignore AppleDouble sidecars of the workstreams and their files and folders", async () => {
    await stream("works/real", "working");
    for (const path of ["._works", "works/._real", "works/real/._state.mdcx", "works/real/._state.md", "works/real/._state", "._overview.md"])
      await fixture(root, path, APPLE_DOUBLE);

    const tree = await readTree(root, NOW);

    expect(tree).toMatchObject({ streams: [{ id: "real" }], excluded: [], flagged: [], legacy: [] });
  });

  it("should refuse a directory that is not a state tree, naming what it looked for", async () => {
    await expect(readTree(root, NOW)).rejects.toThrow(join(root, "works"));
  });
});

describe("fn:readTree leases", () => {
  /** a lease that runs past the moment every case is read at. */
  const LIVE = {
    work_id: "alpha",
    owner_session: "session-a",
    token_sha256: "digest",
    expires_at_epoch: NOW.getTime() / 1000 + 600,
  };

  it("should read who holds a live stream's lease and until when", async () => {
    await stream("works/alpha", "working");
    await fixture(root, "works/alpha/lease.json", JSON.stringify(LIVE));

    const tree = await readTree(root, NOW);

    expect(tree.leases).toStrictEqual([
      { stream: "alpha", session: "session-a", expiresAtSeconds: LIVE.expires_at_epoch },
    ]);
    expect(tree.leaseProblems).toStrictEqual([]);
  });

  it("should read a stream with no lease file as unheld rather than unreadable", async () => {
    await stream("works/alpha", "working");

    const tree = await readTree(root, NOW);

    expect(tree.leases).toStrictEqual([]);
    expect(tree.leaseProblems).toStrictEqual([]);
  });

  it("should not follow a lease file that is a link", async () => {
    await stream("works/alpha", "working");
    const elsewhere = await fixture(root, "elsewhere.json", JSON.stringify(LIVE));
    await symlink(elsewhere, join(root, "works", "alpha", "lease.json"));

    const tree = await readTree(root, NOW);

    expect(tree.leases).toStrictEqual([]);
    expect(tree.leaseProblems.map(({ id }) => id)).toStrictEqual(["alpha"]);
  });

  it("should say which lease it could not read rather than guess a holder", async () => {
    await stream("works/alpha", "working");
    await stream("works/beta", "working");
    await fixture(root, "works/alpha/lease.json", "{ not json");
    await fixture(
      root,
      "works/beta/lease.json",
      JSON.stringify({ owner_session: "session-b" }),
    );

    const tree = await readTree(root, NOW);

    expect(tree.leases).toStrictEqual([]);
    expect(tree.leaseProblems.map(({ id }) => id)).toStrictEqual([
      "alpha",
      "beta",
    ]);
  });
});
