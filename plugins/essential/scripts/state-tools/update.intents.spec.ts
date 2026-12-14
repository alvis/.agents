import { parse, select } from "contextual-markdown@1.1.0";
import { describe, expect, it, vi } from "vitest";

import { createStateTree, edit, WORK } from "../state-codec/test-support.ts";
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
const TASKS = [
  ":: state:task {status: planned, summary: Release the contract, targets: [], dependsOn: [task-LFE], required: true, acceptance: [], owner: {role: Tech lead, agent: tech-lead}} #task-REL",
  "  The release.",
  "",
  ":: state:task {status: planned, summary: Write the release notes, targets: [docs/release.md], dependsOn: [], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: Writer, agent: tech-writer}} #task-REL01",
  "  Notes for the release.",
  "",
  ":: state:task {status: planned, summary: Tag the release, targets: [], dependsOn: [task-REL01], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: Release manager, agent: devops}} #task-REL02",
  "  Acceptance: the tag points at the merged commit.",
  "",
  ":: state:task {status: planned, summary: Publish the changelog, targets: [CHANGELOG.md], dependsOn: [task-REL], required: true, acceptance: [], owner: {role: Tech lead, agent: tech-lead}} #task-CDR",
  "  The changelog.",
  "",
].join("\n");

/**
 * the example stream reopened at phase working, holding the release tasks
 * @returns its source
 */
function workingStream(): string {
  return edit("stream", "phase: completed", "phase: working")
    .replace(":: state:note {topic: decision", `${TASKS}\n:: state:note {topic: decision`)
    .replace(/\n:: state:submission[\s\S]*$/, "\n");
}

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

    it("should cite an evidence node the stream already holds by its ref", () => {
      const tree = releaseTree();

      const result = run(tree, [{ finish: "task-REL01", evidence: ["ev-contract-tests"], summary: "Covered by the contract run" }]);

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

    it("should refuse evidence that names a node the stream does not hold", () => {
      const tree = releaseTree();

      const result = run(tree, [{ finish: "task-REL01", evidence: ["ev-missing"], summary: "Done" }]);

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
      expect(source).toContain('nextAction: "Record the submission, then move the stream to reviewing (stream-completion.md)."');
      // the main agent records the submission
      expect(source).toContain("nextOwner: main-agent");
      expect(result.text).toContain("next · Record the submission, then move the stream to reviewing (stream-completion.md).");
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

      const result = run(tree, [{ record: "review", subject: "task-REL", summary: "Round 2" }]);

      expect(result).toEqual({
        status: "refused",
        text: "refused · nothing written\nop 1 record review: no event type 'review'. Types: status, decision, revision, sync, sweep, lease",
      });
    });
  });
});
