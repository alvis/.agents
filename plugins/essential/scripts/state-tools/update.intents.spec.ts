import { parse, select } from "contextual-markdown@1.1.0";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createStateTree, WORK } from "../state-codec/test-support.ts";
import { workingStream } from "./release-test-support.ts";
import { stateUpdate } from "./update.ts";

import type { StateTree } from "../state-codec/test-support.ts";
import type { StateUpdateResult, UpdateDeps, UpdateOp } from "./update.ts";

/** whether `readBatch` throws, so a spec can break every render after the commit */
const reads = vi.hoisted(() => ({ fail: false }));

vi.mock("./read.ts", async (original) => {
  const actual = await original<typeof import("./read.ts")>();

  return {
    ...actual,
    readBatch: (...parameters: Parameters<typeof actual.readBatch>) => {
      if (reads.fail) throw new Error("render broke");

      return actual.readBatch(...parameters);
    },
  };
});

const work = `works/${WORK}`;
const state = `${work}/state.mdcx`;
const journal = `${work}/state/journal.mdcx`;
const evidenceIndex = `${work}/state/evidence.mdcx`;
const segment = (number: string): string => `${work}/state/${number}-evidence.mdcx`;
const decisionsIndex = `${work}/decisions.mdcx`;
const decision = (slug: string): string => `${work}/decisions/${slug}.mdcx`;
const reviewRollUp = `${work}/review.mdcx`;
const area = (name: string): string => `${work}/reviews/${name}.mdcx`;

/**
 * an evidence-log document
 * @param attributes its extra front matter
 * @param nodes its evidence nodes
 * @returns its source
 */
function evidenceLog(attributes: string, nodes = ""): string {
  return `---\nkind: state\ntype: evidence-log\nschema: essential.state/v1\nworkId: ${WORK}\n${attributes}---\n# Evidence\n${nodes}`;
}

/**
 * an evidence node
 * @param ref its ref
 * @param body its prose
 * @returns its source
 */
function evidenceNode(ref: string, body = "The run."): string {
  return `\n:: state:evidence {summary: Earlier proof, locator: {uri: "https://ci.example.com/runs/9"}, inputs: [{uri: "https://ci.example.com/runs/9"}]} #${ref}\n  ${body}\n`;
}

/** a release parent with two subtasks in a chain, and a changelog task waiting on the whole release */
/**
 * a state tree whose stream is working on the release
 * @returns the tree
 */
function releaseTree(): StateTree {
  const tree = createStateTree();

  tree.write(state, workingStream());

  return tree;
}

/**
 * the injected dependencies, with a writer applying operations straight to the tree
 * @param tree the state tree
 * @returns the dependencies
 */
function depsFor(tree: StateTree): UpdateDeps {
  const held = { status: "held", token: "token", remainingMs: 1_800_000 } as const;

  return {
    caller: { role: "main" },
    lease: { status: () => held, renew: () => held },
    citing: () => ({ nodes: [], unreadable: [] }),
    writer: () => (operation) => {
      if (!("remove" in operation)) tree.write(operation.path, operation.content);

      return { status: "written" };
    },
    now: () => new Date("2026-12-13T10:00:00Z"),
  };
}

/**
 * runs one call against the tree
 * @param tree the state tree
 * @param ops the ops
 * @param extra the rest of the call
 * @returns the reply
 */
function run(tree: StateTree, ops: readonly UpdateOp[], extra: { readonly dryRun?: boolean; readonly read?: readonly object[] } = {}): StateUpdateResult {
  return stateUpdate(tree.root, { stream: WORK, ops, ...extra } as never, depsFor(tree));
}

/**
 * reads one node's attributes
 * @param source the document
 * @param ref the node
 * @returns its attributes
 */
function attributesOf(source: string, ref: string): Readonly<Record<string, unknown>> {
  return ((select(parse(source), { ref })[0]?.node as { readonly attributes?: Readonly<Record<string, unknown>> } | undefined)?.attributes) ?? {};
}

/**
 * reads a document's front matter
 * @param source the document
 * @param type its root type, without the `state:` prefix
 * @returns its attributes
 */
function frontOf(source: string, type: string): Readonly<Record<string, unknown>> {
  return ((select(parse(source), { node: `state:${type}` })[0]?.node as { readonly attributes?: Readonly<Record<string, unknown>> } | undefined)?.attributes) ?? {};
}

/**
 * reads a document's headings
 * @param source the document
 * @returns their text, in order
 */
function headingsOf(source: string): readonly string[] {
  return source.split("\n").filter((line) => line.startsWith("#")).map((line) => line.replace(/^#+ /, ""));
}

/**
 * reads the segments an evidence index lists
 * @param source the index
 * @returns the file names
 */
function segmentsIn(source: string): unknown {
  return (select(parse(source), { node: "state:evidence-log" }).find((match) => match.path.length === 0)?.node as { readonly attributes?: { readonly segments?: unknown } } | undefined)?.attributes?.segments;
}

/** a finish of the first subtask with one file-backed evidence entry */
const FINISH_NOTES: UpdateOp = { finish: "task-REL01", evidence: [{ uri: "goal.mdcx#sc-1" }], summary: "Release notes written" };

describe("fn:stateUpdate intents", () => {
  describe("finish", () => {
    it("should write the task, its evidence, its event, the roll-up and the next action under one revision", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES]);
      const source = tree.read(state);
      const evidence = tree.read(segment("001"));
      const hash = expect.stringMatching(/^mdcx-c1:sha256:[\da-f]{64}$/);

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-REL01")).toMatchObject({ status: "done", evidence: ["state/001-evidence.mdcx#ev-rel01"] });
      expect(attributesOf(source, "ev-rel01")).toEqual({});
      // a path the op gives relative to the stream is rebased onto the segment that cites it
      expect(attributesOf(evidence, "ev-rel01")).toEqual({
        summary: "Release notes written",
        locator: { uri: "../goal.mdcx#sc-1", hash },
        inputs: [{ uri: "../goal.mdcx#sc-1", hash }],
      });
      expect(segmentsIn(tree.read(evidenceIndex))).toEqual(["001-evidence.mdcx"]);
      expect(attributesOf(source, "task-REL")).toMatchObject({ status: "working" });
      expect(attributesOf(source, "")).toBeDefined();
      expect(source).toContain("nextAction: \"task-REL02: Tag the release\"");
      expect(source).toContain("nextOwner: devops");
      expect(source).toContain("stateRevision: 8");
      expect(source).toContain("updated: 2026-12-13T10:00:00Z");
      expect(attributesOf(tree.read(journal), "event-8-1")).toEqual({
        at: "2026-12-13T10:00:00Z",
        actor: "main-agent",
        capability: "essential:main",
        eventType: "status",
        subject: "task-REL01",
        summary: "Release notes written",
        evidence: ["001-evidence.mdcx#ev-rel01"],
      });
    });

    it("should list every derived change and say the write is verified", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES]);
      const [header, changes, ...rest] = result.text.split("\n");

      expect(header).toMatch(/^ok · atlas-billing state r8 · state\.mdcx /);
      expect(changes?.split(" · ")).toEqual([
        "task-REL01.status → done",
        "task-REL01.evidence → [\"state/001-evidence.mdcx#ev-rel01\"]",
        "task-REL.status → working",
        "001-evidence +ev-rel01",
        "journal +event-8-1",
        "nextAction → task-REL02: Tag the release",
        "nextOwner → devops",
        "state/evidence.mdcx opened with state/001-evidence.mdcx",
      ]);
      expect(rest.join("\n")).toContain("verified · state.mdcx, state/001-evidence.mdcx, state/evidence.mdcx, state/journal.mdcx");
      // the test writer marks no checkpoint
      expect(result.text).not.toContain("checkpoint");
    });

    it("should carry the next runnable task in full after a finish that only mentions it", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES]);
      const next = result.text.slice(result.text.indexOf("## next runnable"));

      expect(next).toContain("task-REL02 · Status: planned");
      expect(next).toContain("Tag the release");
      expect(next).toContain("Acceptance: the tag points at the merged commit");
      expect(next).toContain("devops");
      expect(next).not.toContain("task-CDR");
    });

    it("should render in full a runnable task the call neither started nor named", () => {
      const tree = releaseTree();
      const announce = ":: state:task {status: planned, summary: Draft the announcement, targets: [docs/announce.md], dependsOn: [], required: true, acceptance: [], owner: {role: Writer, agent: tech-writer}} #task-ANN\n  Acceptance: the announcement names the release.\n\n";

      tree.write(state, tree.read(state).replace(":: state:note {topic: decision", `${announce}:: state:note {topic: decision`));

      const result = run(tree, [FINISH_NOTES]);
      const next = result.text.slice(result.text.indexOf("## next runnable"));

      expect(next).toMatch(/^task-ANN \| planned \| Draft the announcement \|/m);
    });

    it("should keep a committed finish's outcome when a render after the commit fails", () => {
      const tree = releaseTree();

      reads.fail = true;

      try {
        const result = run(tree, [FINISH_NOTES]);

        expect(result.status).toBe("ok");
        expect(result.text).toContain("verified · state.mdcx, state/001-evidence.mdcx, state/evidence.mdcx, state/journal.mdcx");
        expect(result.text).toMatch(/^next runnable not rendered: render broke$/m);
        expect(attributesOf(tree.read(state), "task-REL01")).toMatchObject({ status: "done" });
      } finally {
        reads.fail = false;
      }
    });

    it("should keep an unverified outcome when rendering what disk holds fails", () => {
      const tree = releaseTree();
      const deps = depsFor(tree);

      reads.fail = true;

      try {
        const result = stateUpdate(
          tree.root,
          { stream: WORK, ops: [FINISH_NOTES] },
          {
            ...deps,
            writer: () => (operation) => {
              if (!("remove" in operation)) tree.write(operation.path, operation.path === state ? `${operation.content}\nStray.\n` : operation.content);

              return { status: "written" };
            },
          },
        );

        expect(result.status).toBe("unverified");
        expect(result.text).toMatch(/^unverified · state\.mdcx on disk does not match what this call wrote; read it before writing again$/m);
        expect(result.text).toMatch(/^state\.mdcx \(on disk\) not rendered: render broke$/m);
      } finally {
        reads.fail = false;
      }
    });

    it("should leave the next runnable task to a read the call already asks for", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES], { read: [{ view: "runnable" }] });

      expect(result.text).not.toContain("## next runnable");
      expect(result.text).toContain("## read 1\nRunnable (1):");
    });

    it("should set the next action and owner the op names", () => {
      const tree = releaseTree();

      const result = run(tree, [{ ...FINISH_NOTES, next: { action: "Ask the user which tag to cut.", owner: "user" } }]);

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("nextAction: Ask the user which tag to cut.");
      expect(tree.read(state)).toContain("nextOwner: user");
    });

    it.each([
      { finish: "task-REL01", evidence: ["ev-contract-tests"], summary: "Covered by the contract run" },
      { finish: "task-REL01", proof: "ev-contract-tests" },
    ])("should cite an evidence node the stream already holds by its ref", (op) => {
      const tree = releaseTree();

      const result = run(tree, [op]);

      expect(result.status).toBe("ok");
      expect(attributesOf(tree.read(state), "task-REL01")).toMatchObject({ evidence: ["#ev-contract-tests"] });
      expect(attributesOf(tree.read(journal), "event-8-1")).toMatchObject({ evidence: ["../state.mdcx#ev-contract-tests"] });
    });

    it("should cite an evidence node a segment holds by its ref", () => {
      const tree = releaseTree();

      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-seg")));

      const result = run(tree, [{ finish: "task-REL01", evidence: ["ev-seg"], summary: "Covered by the earlier run" }]);

      expect(result.status).toBe("ok");
      expect(attributesOf(tree.read(state), "task-REL01")).toMatchObject({ evidence: ["state/001-evidence.mdcx#ev-seg"] });
      expect(attributesOf(tree.read(journal), "event-8-1")).toMatchObject({ evidence: ["001-evidence.mdcx#ev-seg"] });
    });

    it("should give new evidence a ref no segment or registry node holds", () => {
      const tree = releaseTree();

      for (const path of [state, journal]) tree.write(path, tree.read(path).replaceAll("ev-contract-tests", "ev-rel01"));
      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-rel01-2")));

      const result = run(tree, [FINISH_NOTES]);

      expect(result.status).toBe("ok");
      expect(attributesOf(tree.read(state), "task-REL01")).toMatchObject({ evidence: ["state/001-evidence.mdcx#ev-rel01-3"] });
    });

    it("should open the next segment when new evidence would take the current one past the limit", () => {
      const tree = releaseTree();

      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-big", "y".repeat(16_000))));

      const result = run(tree, [FINISH_NOTES]);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[1]).toContain("evidence rolled into state/002-evidence.mdcx");
      expect(attributesOf(tree.read(segment("002")), "ev-rel01")).toMatchObject({ summary: "Release notes written" });
      expect(attributesOf(tree.read(state), "task-REL01")).toMatchObject({ evidence: ["state/002-evidence.mdcx#ev-rel01"] });
      expect(segmentsIn(tree.read(evidenceIndex))).toEqual(["001-evidence.mdcx", "002-evidence.mdcx"]);
    });

    it("should write an evidence node larger than a segment into a segment of its own, warning with that segment's size", () => {
      const tree = releaseTree();

      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-seg")));

      const node = { type: "evidence", ref: "ev-big", attrs: { summary: "Large proof", locator: { uri: "../goal.mdcx#sc-1" }, inputs: [{ uri: "../goal.mdcx#sc-1" }] }, body: "y".repeat(17_000) };
      const result = run(tree, [{ doc: "evidence-log", append: node }]);
      const written = tree.read(segment("002"));
      const warned = /(?:^|; )state\/002-evidence\.mdcx is ([\d,]+) bytes/.exec(result.warning ?? "");

      expect(result.status).toBe("ok");
      expect(written).toContain("#ev-big");
      expect(Number(warned?.[1]?.replaceAll(",", ""))).toBe(Buffer.byteLength(written));
    });

    it.each([
      ["a parent", "task-REL", "task-REL is a parent; its status rolls up from its subtasks"],
      ["a settled task", "task-LFE", "task-LFE is done; finish takes a planned or working task"],
      ["a task still waiting", "task-REL02", "task-REL02 waits on task-REL01 (planned)"],
    ])("should refuse to finish %s, writing nothing", (_, ref, reason) => {
      const tree = releaseTree();
      const before = tree.read(state);

      const result = run(tree, [{ finish: ref, evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Done" }]);

      expect(result).toEqual({ status: "refused", text: `refused · nothing written\nop 1 finish ${ref}: ${reason}` });
      expect(tree.read(state)).toBe(before);
    });

    it("should refuse a finish without evidence", () => {
      const tree = releaseTree();

      const result = run(tree, [{ finish: "task-REL01", evidence: [], summary: "Done" }]);

      expect(result).toEqual({ status: "refused", text: "refused · nothing written\nop 1 finish task-REL01: name at least one evidence entry" });
    });

    it.each([
      { finish: "task-REL01", evidence: ["ev-missing"], summary: "Done" },
      { finish: "task-REL01", proof: "ev-missing" },
    ])("should refuse evidence that names a node the stream does not hold", (op) => {
      const tree = releaseTree();

      const result = run(tree, [op]);

      expect(result.status).toBe("refused");
      expect(result.text).toContain("op 1 finish task-REL01: no evidence node ev-missing in the stream");
    });

    it("should say submission is next once no required task remains, leaving the phase", () => {
      const tree = releaseTree();
      const evidence = [{ uri: "https://ci.example.com/runs/1" }];

      const result = run(tree, [
        { finish: "task-REL01", evidence, summary: "Notes written" },
        { finish: "task-REL02", evidence, summary: "Tagged" },
        { start: "task-CDR" },
        { finish: "task-CDR", evidence, summary: "Changelog published" },
      ]);
      const source = tree.read(state);

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-REL")).toMatchObject({ status: "done", evidence: ["state/001-evidence.mdcx#ev-rel01", "state/001-evidence.mdcx#ev-rel02"] });
      expect(source).toContain("phase: working");
      expect(source).toContain("stateRevision: 8");
      expect(frontOf(source, "stream").nextAction).toBe("Submit the work for review: state_stream submit with the pull requests, or the deliverables and their accepter.");
      // the main agent records the submission
      expect(source).toContain("nextOwner: main-agent");
      expect(result.text).toContain("next · Submit the work for review: state_stream submit with the pull requests, or the deliverables and their accepter.");
      expect(result.text).not.toContain("## next runnable");
    });

    it("should derive the next action once a later finish of the call rolls the parent up", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES, { finish: "task-REL02", evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Tagged" }]);
      const source = tree.read(state);
      const changes = result.text.split("\n")[1]?.split(" · ") ?? [];

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-REL")).toMatchObject({ status: "done" });
      expect(source).toContain('nextAction: "task-CDR: Publish the changelog"');
      expect(source).toContain("nextOwner: tech-lead");
      // only the value the call writes is reported; tech-lead already owned the next step
      expect(changes.filter((change) => /^next(?:Action|Owner) /.test(change))).toEqual(["nextAction → task-CDR: Publish the changelog"]);
      expect(result.text.slice(result.text.indexOf("## next runnable"))).toContain("task-CDR");
    });

    it("should derive the next action after the roll-up a single finish completes", () => {
      const tree = releaseTree();

      tree.write(
        state,
        tree
          .read(state)
          .replace("{status: planned, summary: Release the contract", "{status: working, summary: Release the contract")
          .replace("{status: planned, summary: Write the release notes", '{status: done, evidence: ["#ev-contract-tests"], summary: Write the release notes'),
      );

      const result = run(tree, [{ finish: "task-REL02", evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Tagged" }]);
      const source = tree.read(state);

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-REL")).toMatchObject({ status: "done" });
      expect(source).toContain('nextAction: "task-CDR: Publish the changelog"');
      expect(result.text.split("\n")[1]).toContain("nextAction → task-CDR: Publish the changelog");
    });

    it.each([
      ["a set of the call after the finish", [FINISH_NOTES, { set: "@nextAction", to: "Ask the user which tag to cut." }], "Ask the user which tag to cut."],
      [
        "the only finish naming one, before a finish naming none",
        [{ ...FINISH_NOTES, next: { action: "Cut the tag by hand." } }, { finish: "task-REL02", evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Tagged" }],
        "Cut the tag by hand.",
      ],
      [
        "the later of two finishes naming one",
        [{ ...FINISH_NOTES, next: { action: "Cut the tag by hand." } }, { finish: "task-REL02", evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Tagged", next: { action: "Publish the changelog now." } }],
        "Publish the changelog now.",
      ],
    ] as const)("should write the explicit next action %s names over the derived one, reporting it once", (_, ops, action) => {
      const tree = releaseTree();

      const result = run(tree, ops as readonly UpdateOp[]);
      const changes = result.text.split("\n")[1]?.split(" · ") ?? [];

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain(`nextAction: ${action}`);
      expect(changes.filter((change) => change.startsWith("nextAction "))).toEqual([`nextAction → ${action}`]);
    });

    it("should name what the remaining required tasks wait on when none can start", () => {
      const tree = releaseTree();

      tree.write(state, tree.read(state).replace("{status: planned, summary: Tag the release", "{status: blocked, unblock: Wait for the tag window, summary: Tag the release"));

      const result = run(tree, [FINISH_NOTES]);
      const source = tree.read(state);

      expect(result.status).toBe("ok");
      expect(source).toContain('nextAction: "No task can start; waiting on task-REL02 (blocked), task-REL (planned)"');
      expect(source).toContain("nextOwner: main-agent");
      expect(result.text).toContain("next · No task can start; waiting on task-REL02 (blocked), task-REL (planned)");
    });

    it.each([
      ["a set of the call", [FINISH_NOTES, { set: "@nextAction", to: "Ask the user which tag to cut." }]],
      ["the finish", [{ ...FINISH_NOTES, next: { action: "Cut the tag by hand." } }]],
    ] as const)("should leave the next owner as it stood when %s names only the next action", (_, ops) => {
      const tree = releaseTree();

      const result = run(tree, ops as readonly UpdateOp[]);
      const changes = result.text.split("\n")[1]?.split(" · ") ?? [];

      expect(result.status).toBe("ok");
      // the derived owner would be devops, task-REL02's agent
      expect(tree.read(state)).toContain("nextOwner: tech-lead");
      expect(changes.filter((change) => change.startsWith("nextOwner "))).toEqual([]);
    });

    it("should label the events of a task started and finished in one call", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES, { start: "task-REL02" }, { finish: "task-REL02", evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Tagged" }]);
      const changes = result.text.split("\n")[1]?.split(" · ") ?? [];

      expect(result.status).toBe("ok");
      expect(changes).toEqual(expect.arrayContaining(["journal +event-8-2 (start task-REL02)", "journal +event-8-3 (finish task-REL02)"]));
      expect(changes.filter((change) => change.startsWith("task-REL02.status "))).toEqual(["task-REL02.status → done"]);
    });

    it("should name the next runnable task's role as the next owner when it names no agent", () => {
      const tree = releaseTree();

      tree.write(state, tree.read(state).replace("owner: {role: Release manager, agent: devops}", "owner: {role: Release manager}"));

      const result = run(tree, [FINISH_NOTES]);

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("nextOwner: Release manager");
    });

    it("should trim a runnable task a start of the call set to the fields the change line leaves out", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES, { start: "task-REL02" }]);
      const next = result.text.slice(result.text.indexOf("## next runnable"));

      expect(next).toContain("task-REL02");
      expect(next).toContain("Acceptance: the tag points at the merged commit");
      expect(next).not.toMatch(/Status:|working|Tag the release|devops/);
    });

    it("should preview every derived change under a dry run, writing nothing", () => {
      const tree = releaseTree();
      const before = [tree.read(state), tree.read(journal)];

      const result = run(tree, [FINISH_NOTES], { dryRun: true });

      expect(result.status).toBe("dry_run");
      expect(result.text.split("\n")[1]).toContain("task-REL.status → working · 001-evidence +ev-rel01 · journal +event-8-1 · nextAction → task-REL02: Tag the release");
      expect(result.text).toContain("## next runnable");
      expect(result.text).not.toContain("checkpoint");
      expect([tree.read(state), tree.read(journal)]).toEqual(before);
      expect(() => tree.read(evidenceIndex)).toThrow();
    });
  });

  describe("start", () => {
    it("should finish one task and start the next in one call (E4)", () => {
      const tree = releaseTree();

      const result = run(tree, [FINISH_NOTES, { start: "task-REL02" }]);
      const source = tree.read(state);

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-REL01")).toMatchObject({ status: "done" });
      expect(attributesOf(source, "task-REL02")).toMatchObject({ status: "working" });
      expect(source).toContain("stateRevision: 8");
      expect(attributesOf(tree.read(journal), "event-8-2")).toMatchObject({ eventType: "status", subject: "task-REL02", summary: "Started: Tag the release" });
      expect(result.text.split("\n")[1]).toContain("task-REL02.status → working · journal +event-8-2");
      expect(result.text).not.toContain("cited by");
      expect(result.text.split("\n").filter((line) => line.startsWith("task-REL02"))).toEqual([expect.not.stringContaining("Status:")]);
    });

    it("should move a planned stream and its overview row to working on its first start", () => {
      const tree = releaseTree();

      tree.write(state, workingStream().replace("phase: working", "phase: planned"));
      tree.write("overview.mdcx", tree.read("overview.mdcx").replace("{phase: working, headline: Typed state contract", "{phase: planned, headline: Typed state contract"));

      const result = run(tree, [{ start: "task-REL01" }]);

      expect(result.status).toBe("ok");
      expect(frontOf(tree.read(state), "stream").phase).toBe("working");
      expect(attributesOf(tree.read("overview.mdcx"), `stream-${WORK}`)).toMatchObject({ phase: "working", lastProgress: "2026-12-13" });
      expect(attributesOf(tree.read(state), "task-REL01")).toMatchObject({ status: "working" });
      expect(attributesOf(tree.read(journal), "event-8-1")).toMatchObject({ eventType: "status", subject: "task-REL01" });
    });

    it("should leave a stream that is already working as it stands, and write no overview where there is none", () => {
      const tree = releaseTree();

      tree.write(state, workingStream().replace("phase: working", "phase: planned"));
      rmSync(join(tree.root, "overview.mdcx"));

      const first = run(tree, [{ start: "task-REL01" }]);
      const again = run(tree, [{ finish: "task-REL01", evidence: [{ uri: "https://ci.example.com/runs/1" }], summary: "Notes written" }, { start: "task-REL02" }]);

      expect([first.status, again.status]).toEqual(["ok", "ok"]);
      expect(frontOf(tree.read(state), "stream").phase).toBe("working");
      expect(existsSync(join(tree.root, "overview.mdcx"))).toBe(false);
      expect(again.text).not.toContain("phase →");
    });

    it("should leave an overview without the stream's row as it stands, even beside a row whose ref shares its prefix", () => {
      const tree = releaseTree();

      tree.write(state, workingStream().replace("phase: working", "phase: planned"));
      tree.write("overview.mdcx", tree.read("overview.mdcx").replace(`#stream-${WORK}`, `#stream-${WORK}-two`));

      const overview = tree.read("overview.mdcx");

      expect(run(tree, [{ start: "task-REL01" }]).status).toBe("ok");
      expect(tree.read("overview.mdcx")).toBe(overview);
    });

    it("should still refuse a phase the call sets itself beside a start, writing nothing", () => {
      const tree = releaseTree();

      tree.write(state, workingStream().replace("phase: working", "phase: planned"));

      const before = tree.read(state);
      const result = run(tree, [{ start: "task-REL01" }, { set: "@phase", to: "working" }]);

      expect(result).toEqual({ status: "refused", text: "refused · nothing written\nop 2 set @phase: a stream's phase moves only through state_stream submit, complete, reopen, park, or unpark, or the first start of a planned stream" });
      expect(tree.read(state)).toBe(before);
    });

    it("should roll the parent up when its first subtask starts", () => {
      const tree = releaseTree();

      run(tree, [{ start: "task-REL01" }]);

      expect(attributesOf(tree.read(state), "task-REL")).toMatchObject({ status: "working" });
    });

    it.each([
      ["a task waiting on a sibling", "task-REL02", "task-REL02 waits on task-REL01 (planned)"],
      ["a task waiting on a parent", "task-CDR", "task-CDR waits on task-REL (planned)"],
      ["a parent", "task-REL", "task-REL is a parent; its status rolls up from its subtasks"],
      ["a settled task", "task-LFE", "task-LFE is done; start takes a planned task"],
    ])("should refuse to start %s, writing nothing", (_, ref, reason) => {
      const tree = releaseTree();
      const before = tree.read(state);

      const result = run(tree, [{ start: ref }]);

      expect(result).toEqual({ status: "refused", text: `refused · nothing written\nop 1 start ${ref}: ${reason}` });
      expect(tree.read(state)).toBe(before);
    });
  });

  describe("evidence routing", () => {
    /** a path locator, as a finish gives it relative to the stream and an evidence-log append relative to the log's folder */
    const proof = (ref: string): UpdateOp => ({ doc: "evidence-log", append: { type: "evidence", ref, attrs: { summary: "Generic proof", locator: { uri: "../goal.mdcx#sc-1" }, inputs: [{ uri: "../goal.mdcx#sc-1" }] } } });

    it.each([
      ["two finishes", [FINISH_NOTES, { start: "task-REL02" }, { finish: "task-REL02", evidence: [{ uri: "goal.mdcx#sc-1" }], summary: "Tagged" }]],
      ["two generic appends", [proof("ev-one"), proof("ev-two")]],
    ] as const)("should roll rather than refuse when %s together fill the segment, counting the hashes of each", (_, ops) => {
      const failures: string[] = [];

      // rooms inside the window, measured on these fixtures, where both nodes fit before their hashes are filled and not after
      for (const room of [470, 530, 590]) {
        const tree = releaseTree();
        const shell = evidenceLog("", evidenceNode("ev-pad", ""));

        tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
        tree.write(segment("001"), evidenceLog("", evidenceNode("ev-pad", "p".repeat(16_384 - room - Buffer.byteLength(shell)))));

        const result = run(tree, ops as readonly UpdateOp[]);
        const sizes = ["001", "002"].map((number) => {
          try {
            return Buffer.byteLength(tree.read(segment(number)));
          } catch {
            return 0;
          }
        });

        if (result.status !== "ok" || sizes.some((size) => size > 16_384)) failures.push(`room ${room}: ${result.status} ${sizes.join("/")} ${result.text.split("\n").slice(1, 2).join("")}`);
      }

      expect(failures).toEqual([]);
    });

    it.each([
      ["appended", { doc: "stream", append: { type: "evidence", ref: "ev-manual", attrs: { summary: "Manual check", locator: { uri: "goal.mdcx#sc-1" }, inputs: [{ uri: "goal.mdcx#sc-1" }] } } }],
      ["inserted", { doc: "stream", insert: { type: "evidence", ref: "ev-manual", attrs: { summary: "Manual check", locator: { uri: "goal.mdcx#sc-1" }, inputs: [{ uri: "goal.mdcx#sc-1" }] } }, after: "ev-contract-tests" }],
    ] as const)("should route new evidence %s to the registry into the current segment, rebasing its paths", (_, op) => {
      const tree = releaseTree();
      const hash = expect.stringMatching(/^mdcx-c1:sha256:[\da-f]{64}$/);

      const result = run(tree, [op as UpdateOp]);

      expect(result.status).toBe("ok");
      expect(tree.read(state)).not.toContain("#ev-manual");
      expect(attributesOf(tree.read(segment("001")), "ev-manual")).toEqual({
        summary: "Manual check",
        locator: { uri: "../goal.mdcx#sc-1", hash },
        inputs: [{ uri: "../goal.mdcx#sc-1", hash }],
      });
      expect(result.text.split("\n")[1]?.split(" · ")[0]).toBe("+ev-manual → state/001-evidence.mdcx");
    });

    it("should refuse new evidence sent to a named segment whose ref the registry holds", () => {
      const tree = releaseTree();

      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-seg")));

      const result = run(tree, [{ ...proof("ev-contract-tests"), slug: "001-evidence" } as UpdateOp]);

      expect(result).toEqual({ status: "refused", text: "refused · nothing written\nop 1 append ev-contract-tests: ev-contract-tests already names evidence in state.mdcx; pick another ref" });
    });

    it("should route new evidence sent to an older named segment into the current one", () => {
      const tree = releaseTree();

      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx, 002-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-seg")));
      tree.write(segment("002"), evidenceLog("", evidenceNode("ev-seg-2")));

      const result = run(tree, [{ ...proof("ev-one"), slug: "001-evidence" } as UpdateOp]);

      expect(result.status).toBe("ok");
      expect(tree.read(segment("001"))).not.toContain("#ev-one");
      expect(tree.read(segment("002"))).toContain("#ev-one");
    });

    it("should read a path in an evidence-log append relative to the log's folder", () => {
      const tree = releaseTree();

      const result = run(tree, [proof("ev-one")]);

      expect(result.status).toBe("ok");
      expect(attributesOf(tree.read(segment("001")), "ev-one")).toMatchObject({ locator: { uri: "../goal.mdcx#sc-1", hash: expect.any(String) } });
    });

    it.each([
      ["the registry", "ev-contract-tests", "state.mdcx"],
      ["a segment", "ev-seg", "state/001-evidence.mdcx"],
    ])("should refuse new evidence whose ref %s already holds, naming where", (_, ref, where) => {
      const tree = releaseTree();

      tree.write(evidenceIndex, evidenceLog("segments: [001-evidence.mdcx]\n"));
      tree.write(segment("001"), evidenceLog("", evidenceNode("ev-seg")));

      const result = run(tree, [{ ...proof(ref), doc: "stream" } as UpdateOp]);

      expect(result).toEqual({ status: "refused", text: `refused · nothing written\nop 1 append ${ref}: ${ref} already names evidence in ${where}; pick another ref` });
    });

    it("should route a generic append to the evidence log into its current segment", () => {
      const tree = releaseTree();
      const node = { type: "evidence", ref: "ev-manual", attrs: { summary: "Manual check", locator: { uri: "https://ci.example.com/runs/2" }, inputs: [{ uri: "https://ci.example.com/runs/2" }] } };

      const result = run(tree, [{ doc: "evidence-log", append: node }]);

      expect(result.status).toBe("ok");
      expect(attributesOf(tree.read(segment("001")), "ev-manual")).toMatchObject({ summary: "Manual check" });
    });

    it("should keep editing evidence the registry already holds", () => {
      const tree = releaseTree();

      const result = run(tree, [{ set: "ev-contract-tests.summary", to: "Contract tests still pass" }]);

      expect(result.status).toBe("ok");
      expect(attributesOf(tree.read(state), "ev-contract-tests")).toMatchObject({ summary: "Contract tests still pass" });
    });
  });

  describe("record", () => {
    it("should append one event with the ref the engine assigns", () => {
      const tree = releaseTree();

      const result = run(tree, [{ record: "decision", subject: "task-REL", summary: "Tag from main" }]);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[1]).toBe("+event-8-1");
      expect(attributesOf(tree.read(journal), "event-8-1")).toEqual({
        at: "2026-12-13T10:00:00Z",
        actor: "main-agent",
        capability: "essential:main",
        eventType: "decision",
        subject: "task-REL",
        summary: "Tag from main",
      });
    });

    it("should number a second event of the call after the first", () => {
      const tree = releaseTree();

      run(tree, [
        { record: "decision", subject: "task-REL", summary: "Tag from main" },
        { record: "sync", subject: "task-REL", summary: "Synced the tracker" },
      ]);

      expect(attributesOf(tree.read(journal), "event-8-2")).toMatchObject({ eventType: "sync" });
    });

    it("should roll a full journal into a new segment", () => {
      const tree = releaseTree();
      const padding = Array.from(
        { length: 80 },
        (_, index) => `:: state:event {at: 2026-12-05T18:00:00Z, actor: tech-lead, capability: "essential:takeover", eventType: status, subject: task-LFE, summary: ${"Padding ".repeat(20)}} #event-6-${index + 1}\n`,
      ).join("\n");

      tree.write(journal, `${tree.read(journal)}\n\n${padding}`);

      const result = run(tree, [{ record: "decision", subject: "task-REL", summary: "Tag from main" }]);

      expect(result.status).toBe("ok");
      expect(result.text.split("\n")[1]).toBe("+event-8-1 · journal rolled into state/001-journal.mdcx");
      expect(attributesOf(tree.read(`${work}/state/001-journal.mdcx`), "event-8-1")).toMatchObject({ eventType: "decision" });
    });

    it("should refuse an event type outside the journal's", () => {
      const tree = releaseTree();

      const result = run(tree, [{ record: "approval", subject: "task-REL", summary: "Round 2" }]);

      expect(result).toEqual({
        status: "refused",
        text: "refused · nothing written\nop 1 record approval: no event type 'approval'. Types: status, decision, revision, sync, sweep, review, lease",
      });
    });
  });

  describe("decide", () => {
    const VENDOR: UpdateOp = { decide: "vendor-zod", headline: "Vendor Zod", decision: "Vendor Zod 4 into the plugin.", rationale: "The registry was down twice.", provenance: ["User approval 2026-12-13"] };
    const SWEEP: UpdateOp = { ...VENDOR, status: "accepted", affects: ["task-LFE@7"], invalidates: ["state.mdcx#ev-contract-tests"] } as UpdateOp;

    it("should write alternatives given as a list one to a bullet", () => {
      const tree = releaseTree();

      const result = run(tree, [{ ...VENDOR, alternatives: ["Keep the registry.", "Mirror it."] } as UpdateOp]);

      expect(result.status).toBe("ok");
      expect(tree.read(decision("vendor-zod")).split("## ")[3]?.match(/Keep the registry\.|Mirror it\.|- /g)).toEqual(["- ", "Keep the registry.", "- ", "Mirror it."]);
    });

    it("should write the decision from the template, its overview row and its event under one revision", () => {
      const tree = releaseTree();

      const result = run(tree, [{ ...VENDOR, alternatives: "Keep the registry.", tradeoffs: ["A larger plugin"], impact: "Installs work offline." } as UpdateOp]);
      const [, changes, ...rest] = result.text.split("\n");
      const source = tree.read(decision("vendor-zod"));

      expect(result.status).toBe("ok");
      expect(frontOf(source, "decision")).toEqual({
        headline: "Vendor Zod",
        owner: "main-agent",
        created: "2026-12-13T10:00:00Z",
        provenance: ["User approval 2026-12-13"],
        schema: "essential.state/v1",
        status: "proposed",
      });
      expect(headingsOf(source)).toEqual(["Vendor Zod", "✅ Decision", "🧭 Rationale", "🔀 Alternatives considered", "🤝 Accepted Trade Offs", "⚖️ Impact"]);
      expect(source).toContain("A larger plugin");
      expect(attributesOf(tree.read(decisionsIndex), "vendor-zod")).toEqual({ path: "decisions/vendor-zod.mdcx" });
      expect(attributesOf(tree.read(journal), "event-8-1")).toMatchObject({ eventType: "decision", subject: WORK, summary: "proposed decisions/vendor-zod.mdcx: Vendor Zod", decision: "../decisions/vendor-zod.mdcx" });
      expect(tree.read(journal)).not.toContain("eventType: sweep");
      expect(tree.read(state)).toContain("stateRevision: 8");
      expect(changes?.split(" · ")).toEqual(["+decisions/vendor-zod.mdcx", "decisions +vendor-zod", "decisions lastReconciled → 2026-12-13T10:00:00Z", "journal +event-8-1"]);
      expect(rest.join("\n")).toContain("verified · state.mdcx, decisions/vendor-zod.mdcx, decisions.mdcx, state/journal.mdcx");
    });

    it("should open the decisions overview with a row for every decision when the stream has none", () => {
      const tree = releaseTree();

      rmSync(join(tree.root, decisionsIndex));

      const result = run(tree, [VENDOR]);
      const index = tree.read(decisionsIndex);

      expect(result.status).toBe("ok");
      expect(index).toContain("records: decisions");
      expect(select(parse(index), { node: "state:record-row" }).map((match) => match.node.ref).toSorted()).toEqual(["json-schema", "vendor-zod", "zod-only"]);
    });

    it("should stale the done task and evidence an accepted decision invalidates, and block what waits on them", () => {
      const tree = releaseTree();

      const result = run(tree, [SWEEP]);
      const source = tree.read(state);
      const changes = result.text.split("\n")[1]?.split(" · ") ?? [];
      const unblock = "revalidate against decisions/vendor-zod.mdcx";

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-LFE")).toMatchObject({ status: "done", validity: { state: "stale", reason: "decisions/vendor-zod.mdcx" } });
      expect(attributesOf(source, "ev-contract-tests")).toMatchObject({ validity: { state: "stale", reason: "decisions/vendor-zod.mdcx" } });
      expect(attributesOf(source, "task-REL01")).toMatchObject({ status: "blocked", unblock });
      expect(attributesOf(source, "task-REL02")).toMatchObject({ status: "blocked", unblock });
      expect(attributesOf(source, "task-REL")).toMatchObject({ status: "blocked", unblock });
      // the changelog waits on the release, not on the decision's targets
      expect(attributesOf(source, "task-CDR")).toMatchObject({ status: "planned" });
      expect(attributesOf(tree.read(journal), "event-8-2")).toMatchObject({
        eventType: "sweep",
        invalidates: ["task-LFE", "ev-contract-tests"],
        summary: "decisions/vendor-zod.mdcx: stale task-LFE, ev-contract-tests; blocked task-REL01, task-REL02",
        decision: "../decisions/vendor-zod.mdcx",
      });
      expect(changes).toEqual(expect.arrayContaining(["state task-REL01.status → blocked", "state task-REL.status → blocked", "journal +event-8-2"]));
      expect(changes.some((change) => change.startsWith("state ev-contract-tests.validity → "))).toBe(true);
      expect(source).toContain("stateRevision: 8");
    });

    it("should accept a proposed decision in one call, running its sweep from the affects it recorded", () => {
      const tree = releaseTree();

      const proposed = run(tree, [{ ...VENDOR, affects: ["task-LFE"] } as UpdateOp]);
      const accepted = run(tree, [{ decide: "vendor-zod", status: "accepted" } as UpdateOp]);
      const events = tree.read(journal);

      expect([proposed.status, accepted.status]).toEqual(["ok", "ok"]);
      expect(frontOf(tree.read(decision("vendor-zod")), "decision")).toMatchObject({ status: "accepted", headline: "Vendor Zod" });
      expect(attributesOf(tree.read(state), "task-LFE")).toMatchObject({ validity: { state: "stale", reason: "decisions/vendor-zod.mdcx" } });
      expect(attributesOf(events, "event-9-1")).toMatchObject({ eventType: "decision", summary: "accepted decisions/vendor-zod.mdcx: Vendor Zod", decision: "../decisions/vendor-zod.mdcx" });
      expect(attributesOf(events, "event-9-2")).toMatchObject({ eventType: "sweep", invalidates: ["task-LFE"] });
    });

    it("should reject a proposed decision in one call with its own event and no sweep", () => {
      const tree = releaseTree();

      run(tree, [{ ...VENDOR, affects: ["task-LFE"] } as UpdateOp]);

      const result = run(tree, [{ decide: "vendor-zod", status: "rejected" } as UpdateOp]);
      const events = select(parse(tree.read(journal)), { node: "state:event" }).map((match) => match.node.ref);

      expect(result.status).toBe("ok");
      expect(frontOf(tree.read(decision("vendor-zod")), "decision")).toMatchObject({ status: "rejected" });
      expect(events.filter((ref) => ref?.startsWith("event-9-"))).toEqual(["event-9-1"]);
      expect(attributesOf(tree.read(journal), "event-9-1")).toMatchObject({ eventType: "decision", summary: "rejected decisions/vendor-zod.mdcx: Vendor Zod", decision: "../decisions/vendor-zod.mdcx" });
      expect(attributesOf(tree.read(state), "task-LFE")).not.toHaveProperty("validity");
    });

    it.each(["proposed", "accepted", "rejected", "superseded"])("should refuse a generic set of a decision's status to %s, naming decide", (status) => {
      const tree = releaseTree();
      const before = tree.read(decision("zod-only"));

      const result = run(tree, [{ doc: "decision", slug: "zod-only", set: "@status", to: status } as UpdateOp]);

      expect(result.status).toBe("refused");
      expect(result.text).toContain(
        "a decision's status moves only through decide: {decide: zod-only, status: accepted} or {decide: zod-only, status: rejected} for a proposed one, or a successor's decide with supersedes: zod-only to reverse an accepted one",
      );
      expect(tree.read(decision("zod-only"))).toBe(before);
    });

    it.each(["affects", "invalidates", "preserves", "supersedes"])("should refuse a generic set of %s on a decision that left proposed, naming supersession", (key) => {
      const tree = releaseTree();
      const before = tree.read(decision("zod-only"));

      const result = run(tree, [{ doc: "decision", slug: "zod-only", set: `@${key}`, to: ["task-REL"] } as UpdateOp]);

      expect(result.status).toBe("refused");
      expect(result.text).toContain(`${key} is fixed once zod-only leaves proposed; record the change as a successor's decide with supersedes: zod-only`);
      expect(tree.read(decision("zod-only"))).toBe(before);
    });

    it("should let a generic set name what a proposed decision affects, for its acceptance to sweep", () => {
      const tree = releaseTree();

      run(tree, [VENDOR]);
      const result = run(tree, [{ doc: "decision", slug: "vendor-zod", set: "@affects", to: ["task-REL"] } as UpdateOp]);

      expect(result.status).toBe("ok");
      expect(frontOf(tree.read(decision("vendor-zod")), "decision")).toMatchObject({ status: "proposed", affects: ["task-REL"] });
    });

    /**
     * a release tree whose notes are finished, so the tag is next
     * @returns the tree
     */
    function notedTree(): StateTree {
      const tree = releaseTree();

      run(tree, [FINISH_NOTES]);

      return tree;
    }

    it("should stale only finished work and block only what depends on it, moving the next step off a blocked task", () => {
      const tree = notedTree();

      const result = run(tree, [{ ...VENDOR, status: "accepted", affects: ["task-REL"] } as UpdateOp]);
      const source = tree.read(state);

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "task-REL01")).toMatchObject({ status: "done", validity: { state: "stale" } });
      expect(attributesOf(source, "task-REL02")).toMatchObject({ status: "blocked" });
      expect(attributesOf(source, "task-CDR")).toMatchObject({ status: "blocked" });
      expect(source).not.toContain('nextAction: "task-REL02: Tag the release"');
      expect(source).toMatch(/nextAction: "?No task can start/);
      expect(source).toContain("nextOwner: main-agent");
    });

    it.each([
      ["a planned task", ["task-REL02"]],
      ["no task at all", ["spec/"]],
    ])("should write no sweep for an accepted decision whose affects name %s", (_, affects) => {
      const tree = notedTree();
      const before = tree.read(state);

      const result = run(tree, [{ ...VENDOR, status: "accepted", affects } as UpdateOp]);
      const events = select(parse(tree.read(journal)), { node: "state:event" }).map((match) => match.node.ref);

      expect(result.status).toBe("ok");
      expect(events.filter((ref) => ref?.startsWith("event-9-"))).toEqual(["event-9-1"]);
      expect(attributesOf(tree.read(state), "task-REL02")).toEqual(attributesOf(before, "task-REL02"));
      expect(tree.read(state)).toContain('nextAction: "task-REL02: Tag the release"');
    });

    it("should supersede a decision and refuse to supersede it again", () => {
      const tree = releaseTree();

      // the example decision is itself superseded; its successor stands accepted
      tree.write(decision("zod-only"), tree.read(decision("zod-only")).replace("status: superseded\nsupersededBy: zod-only.mdcx", "status: accepted"));

      const first = run(tree, [{ ...VENDOR, supersedes: "zod-only" } as UpdateOp]);
      const second = run(tree, [{ ...VENDOR, decide: "zod-native", supersedes: "vendor-zod" } as UpdateOp]);
      const again = run(tree, [{ ...VENDOR, decide: "zod-again", supersedes: "zod-only" } as UpdateOp]);

      expect([first, second]).toMatchObject([{ status: "ok" }, { status: "ok" }]);
      expect(frontOf(tree.read(decision("zod-only")), "decision")).toMatchObject({ status: "superseded", supersededBy: "vendor-zod.mdcx" });
      expect(frontOf(tree.read(decision("vendor-zod")), "decision")).toMatchObject({ status: "superseded", supersededBy: "zod-native.mdcx", supersedes: ["zod-only.mdcx"] });
      expect(frontOf(tree.read(decision("zod-native")), "decision")).toMatchObject({ status: "proposed", supersedes: ["vendor-zod.mdcx"] });
      expect(again).toEqual({ status: "refused", text: "refused · nothing written\nop 1 decide zod-again: decisions/zod-only.mdcx is already superseded by vendor-zod.mdcx; supersede that decision instead" });
    });

    it.each([
      ["no headline", { headline: " " }, "refused", "name the decision's headline"],
      ["no provenance", { provenance: [] }, "refused", "name the decision's provenance: the approval, question, or source it came from"],
      ["a status it does not write", { status: "rejected" }, "refused", "status 'rejected' is not one a new decision takes: proposed, accepted; only a proposed decision is rejected"],
      ["a missing predecessor", { supersedes: "missing" }, "not_found", "no decision decisions/missing.mdcx to supersede"],
      ["a superseded predecessor", { supersedes: "json-schema" }, "refused", "decisions/json-schema.mdcx is already superseded by zod-only.mdcx; supersede that decision instead"],
    ] as const)("should refuse a decision with %s, writing nothing", (_, change, status, reason) => {
      const tree = releaseTree();
      const before = tree.read(state);

      const result = run(tree, [{ ...VENDOR, ...change } as UpdateOp]);

      expect(result).toEqual({ status, text: `refused · nothing written\nop 1 decide vendor-zod: ${reason}` });
      expect(tree.read(state)).toBe(before);
    });

    it.each([
      ["a superseded decision", [], { decide: "json-schema", status: "accepted" }, "json-schema: decisions/json-schema.mdcx already exists as superseded; decide on an existing decision only settles a proposed one, with {decide: json-schema, status: accepted} or {decide: json-schema, status: rejected}"],
      ["an accepted decision, to reject it", [{ ...VENDOR, status: "accepted" }], { decide: "vendor-zod", status: "rejected" }, "vendor-zod: decisions/vendor-zod.mdcx is accepted; reverse it by superseding it: decide a successor with supersedes: vendor-zod"],
      ["a proposed decision, rejected with fields", [VENDOR], { decide: "vendor-zod", status: "rejected", affects: ["task-LFE"] }, "vendor-zod: rejecting decisions/vendor-zod.mdcx keeps its text; drop affects, giving only the status"],
      ["a proposed decision with its text again", [VENDOR], { ...VENDOR, status: "accepted" }, "vendor-zod: accepting decisions/vendor-zod.mdcx keeps its text; drop headline, decision, rationale, provenance, giving only affects, invalidates or preserves"],
    ] as const)("should refuse a decide on %s whose file exists", (_, setup, op, reason) => {
      const tree = releaseTree();

      run(tree, setup as readonly UpdateOp[]);

      const result = run(tree, [op as UpdateOp]);

      expect(result).toEqual({ status: "refused", text: `refused · nothing written\nop 1 decide ${reason}` });
    });

    it("should preview an accepted decision and its sweep under a dry run, writing nothing", () => {
      const tree = releaseTree();
      const before = [tree.read(state), tree.read(journal), tree.read(decisionsIndex)];

      const result = run(tree, [SWEEP], { dryRun: true });

      expect(result.status).toBe("dry_run");
      expect(result.text.split("\n")[1]).toContain("+decisions/vendor-zod.mdcx");
      expect(result.text.split("\n")[1]).toContain("ev-contract-tests.validity → ");
      expect([tree.read(state), tree.read(journal), tree.read(decisionsIndex)]).toEqual(before);
      expect(() => tree.read(decision("vendor-zod"))).toThrow();
    });
  });

  describe("review", () => {
    const REVIEWER = { identity: "coding:review-code", authority: "Delegated testing review" };
    const TESTING: UpdateOp = {
      review: "testing",
      round: 2,
      reviewer: REVIEWER,
      findings: [
        { severity: "P2", status: "open", summary: "Edge case untested", location: "update.ts:120" },
        { severity: "P3", status: "fixed", summary: "Flaky retry", evidence: [{ uri: "https://ci.example.com/runs/2" }] },
        { severity: "P2", status: "skipped", summary: "Old fixture", rationale: "Removed next release", owner: "Tech lead", recheck: "At the next release" },
      ],
    } as UpdateOp;

    it("should open the area with its findings, add it to the roll-up and record one review event", () => {
      const tree = releaseTree();

      const result = run(tree, [TESTING]);
      const source = tree.read(area("testing"));

      expect(result.status).toBe("ok");
      expect(source).toContain("area: testing");
      expect(source).toContain("reviewedRevision: 7");
      expect(source).toMatch(/taskDefinitionHash: [0-9a-f]{64}/);
      expect(source).toContain("# Testing");
      expect(source).toContain("Location: update.ts:120");
      expect(attributesOf(source, "finding-edge-case-untested")).toEqual({ severity: "P2", status: "open", summary: "Edge case untested" });
      expect(attributesOf(source, "finding-flaky-retry")).toMatchObject({ status: "fixed", evidence: [{ summary: "Flaky retry", locator: { uri: "https://ci.example.com/runs/2" } }] });
      expect(attributesOf(tree.read(reviewRollUp), "testing")).toEqual({ path: "reviews/testing.mdcx", open: 1, fixed: 1, acknowledged: 0, deferred: 0, skipped: 1, closed: 2, outstanding: 1 });
      expect(attributesOf(tree.read(journal), "event-8-1")).toMatchObject({ eventType: "review", subject: WORK, summary: "testing round 2: 1 open, 1 fixed, 1 skipped" });
      expect(tree.read(state)).toContain("stateRevision: 8");
      expect(result.text.split("\n")[1]).toContain("review.mdcx rebuilt");
      expect(result.text).toContain("+finding-edge-case-untested (P2 open)");
      expect(result.text).toContain("+finding-flaky-retry (P3 fixed)");
      expect(result.text).toContain("testing: 1 open, 1 fixed, 1 skipped");
      expect(result.text).toContain("verified ·");
    });

    it("should update findings by ref, keeping a reopened finding's disposition as history, and recompute the roll-up and hash", () => {
      const tree = releaseTree();

      const result = run(tree, [
        {
          review: "correctness",
          findings: [
            { ref: "finding-cross-entity", status: "fixed", evidence: [{ uri: "https://ci.example.com/runs/3", summary: "Invariant tests pass" }] },
            { ref: "finding-html-comments", status: "open" },
            { severity: "P2", status: "deferred", summary: "Slow decode" },
          ],
        } as UpdateOp,
      ]);
      const source = tree.read(area("correctness"));

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "finding-html-comments")).toMatchObject({ status: "open", rationale: "Strict prose until decided", owner: "Tech lead", recheck: "When layer 2 renders prose" });
      expect(attributesOf(source, "finding-cross-entity")).toMatchObject({ status: "fixed", evidence: [{ summary: "Invariant tests pass" }] });
      expect(attributesOf(source, "finding-slow-decode")).toEqual({ severity: "P2", status: "deferred", summary: "Slow decode" });
      expect(source).toContain("reviewedRevision: 7");
      expect(attributesOf(tree.read(reviewRollUp), "correctness")).toMatchObject({ open: 1, fixed: 2, acknowledged: 0, deferred: 1, closed: 2, outstanding: 2 });
      expect(result.text).toContain("correctness: 1 open, 2 fixed, 1 deferred");
      expect(source).not.toContain("1bc69279bb5b48e37066e2ae155d143ed5c8779fdd31e52c9a6b7f68af1a59d0");
      expect(source).toMatch(/taskDefinitionHash: [0-9a-f]{64}/);
    });

    it("should open the roll-up with every area when the stream has none", () => {
      const tree = releaseTree();

      rmSync(join(tree.root, reviewRollUp));

      const result = run(tree, [{ review: "creative:render", reviewer: REVIEWER, findings: [{ severity: "P3", status: "open", summary: "Banding in renders" }] } as UpdateOp]);
      const rollUp = tree.read(reviewRollUp);

      expect(result.status).toBe("ok");
      expect(tree.read(area("creative-render"))).toContain("area: creative-render");
      expect(attributesOf(rollUp, "creative-render")).toMatchObject({ path: "reviews/creative-render.mdcx", open: 1, outstanding: 1 });
      expect(attributesOf(rollUp, "correctness")).toMatchObject({ open: 1, fixed: 1, acknowledged: 1 });
    });

    it.each([
      ["fixed without evidence", { severity: "P2", status: "fixed", summary: "Gap" }, "finding 1 (finding-gap): fixed is closed only by evidence of the fix"],
      ["acknowledged without a recheck", { severity: "P2", status: "acknowledged", summary: "Gap", rationale: "Low risk", owner: "Tech lead" }, "finding 1 (finding-gap): acknowledged needs a rationale, an owner and a recheck; missing recheck"],
      [
        "a P1 skipped without risk acceptance",
        { severity: "P1", status: "skipped", summary: "Gap", rationale: "Low risk", owner: "Tech lead", recheck: "Next release" },
        "finding 1 (finding-gap): skipped at P1 needs riskAcceptance, a link to the approval accepting the risk, such as ../approvals.mdcx#approval-risk-1",
      ],
      ["no severity", { status: "open", summary: "Gap" }, "finding 1 (finding-gap): give a severity of P0, P1, P2 or P3"],
    ] as const)("should refuse a finding %s, writing nothing", (_, finding, reason) => {
      const tree = releaseTree();
      const before = tree.read(state);

      const result = run(tree, [{ review: "testing", reviewer: REVIEWER, findings: [finding] } as UpdateOp]);

      expect(result).toEqual({ status: "refused", text: `refused · nothing written\nop 1 review testing: ${reason}` });
      expect(tree.read(state)).toBe(before);
    });

    it.each([
      ["an area outside the seven and no plugin", { review: "audit", reviewer: REVIEWER }, "no review area 'audit'; name alignment, correctness, security, quality, testing, docs, style, or <plugin>:<area>"],
      ["a new area without a reviewer", { review: "testing" }, "name the reviewer {identity, authority} of a new area; reviews/testing.mdcx does not exist yet"],
      ["an area that exists, by a reviewer who is no agent's capability", { review: "correctness", reviewer: { ...REVIEWER, identity: "Marcus" } }, "reviewer.identity 'Marcus' is not an agent's capability, such as coding:code-quality-critic"],
    ] as const)("should refuse a review of %s", (_, change, reason) => {
      const tree = releaseTree();

      const result = run(tree, [{ findings: [{ severity: "P2", status: "open", summary: "Gap" }], ...change } as UpdateOp]);

      expect(result).toEqual({ status: "refused", text: `refused · nothing written\nop 1 review ${change.review}: ${reason}` });
    });

    it("should name everything to correct in a review in one refusal", () => {
      const tree = releaseTree();

      const result = run(tree, [
        {
          review: "testing",
          reviewer: { identity: "Marcus", authority: "critic" },
          findings: [
            { severity: "P2", status: "fixed", summary: "Gap" },
            { severity: "P1", status: "acknowledged", summary: "Flake", rationale: "Rare", riskAcceptance: "agreed in chat" },
            { severity: "P3", status: "skipped", summary: "Typo", rationale: "Rare", owner: "docs", recheck: "next release", riskAcceptance: "agreed in chat" },
            { severity: "P3", status: "open", summary: "Wording" },
          ],
        } as UpdateOp,
      ]);

      expect(result).toEqual({
        status: "refused",
        text: [
          "refused · nothing written",
          "op 1 review testing: reviewer.identity 'Marcus' is not an agent's capability, such as coding:code-quality-critic",
          "finding 1 (finding-gap): fixed is closed only by evidence of the fix",
          "finding 2 (finding-flake): riskAcceptance must link the approval accepting the risk, such as ../approvals.mdcx#approval-risk-1; acknowledged needs a rationale, an owner and a recheck; missing owner, recheck",
          "finding 3 (finding-typo): riskAcceptance must link the approval accepting the risk, such as ../approvals.mdcx#approval-risk-1, or be left out",
        ].join("\n"),
      });
    });

    it("should fix a finding with evidence in an area past the size limit, with a warning", () => {
      const tree = releaseTree();

      tree.write(area("correctness"), tree.read(area("correctness")).replace("Locators now require a revision or hash.", "x".repeat(17_000)));

      const result = run(tree, [{ review: "correctness", findings: [{ ref: "finding-cross-entity", status: "fixed", evidence: [{ uri: "https://ci.example.com/runs/3", summary: "Invariant tests pass" }] }] } as UpdateOp]);
      const source = tree.read(area("correctness"));

      expect(result.status).toBe("ok");
      expect(attributesOf(source, "finding-cross-entity")).toMatchObject({ status: "fixed" });
      expect(result.warning).toContain(`reviews/correctness.mdcx is ${Buffer.byteLength(source).toLocaleString("en-US")} bytes`);
    });

    it("should refuse an invalid op after a valid review under its own op, naming the attribute", () => {
      const tree = releaseTree();

      const result = run(
        tree,
        [
          { review: "correctness", findings: [{ ref: "finding-cross-entity", status: "fixed", evidence: [{ uri: "https://ci.example.com/runs/3", summary: "Invariant tests pass" }] }] },
          { doc: "unresolved", set: "q-1.text", to: "Are HTML comments prose?" },
          { doc: "reviews/correctness", set: "finding-cross-entity.severity", to: "P9" },
        ] as readonly UpdateOp[],
        { dryRun: true },
      );
      const [, failure] = result.text.split("\n");

      expect(result.status).toBe("refused");
      expect(failure).toMatch(/^op 3 set finding-cross-entity\.severity: /);
      expect(failure).toContain("severity");
    });

    it("should preview findings under a dry run, writing nothing", () => {
      const tree = releaseTree();
      const before = [tree.read(state), tree.read(journal), tree.read(reviewRollUp)];

      const result = run(tree, [TESTING], { dryRun: true });

      expect(result.status).toBe("dry_run");
      expect(result.text.split("\n")[1]).toContain("+reviews/testing.mdcx");
      expect([tree.read(state), tree.read(journal), tree.read(reviewRollUp)]).toEqual(before);
      expect(() => tree.read(area("testing"))).toThrow();
    });
  });

  describe("mixed", () => {
    it("should finish a task, record a decision and review findings under one revision", () => {
      const tree = releaseTree();

      const result = run(tree, [
        FINISH_NOTES,
        { decide: "vendor-zod", headline: "Vendor Zod", decision: "Vendor Zod 4.", rationale: "Outages.", provenance: ["User approval"] },
        { review: "correctness", findings: [{ ref: "finding-cross-entity", status: "deferred" }] },
      ] as readonly UpdateOp[]);
      const events = select(parse(tree.read(journal)), { node: "state:event" }).map((match) => match.node.ref);

      expect(result.status).toBe("ok");
      expect(tree.read(state)).toContain("stateRevision: 8");
      expect(events.filter((ref) => ref?.startsWith("event-8-"))).toEqual(["event-8-1", "event-8-2", "event-8-3"]);
      expect(tree.read(decision("vendor-zod"))).toContain("status: proposed");
      expect(attributesOf(tree.read(area("correctness")), "finding-cross-entity")).toMatchObject({ status: "deferred" });
      expect(result.text).toContain("verified ·");
      expect(result.text).toContain("## next runnable");
    });
  });
});
