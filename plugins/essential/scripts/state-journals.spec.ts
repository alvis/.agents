import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "./state-codec.ts";
import { APPLE_DOUBLE, createStateTree, WORK } from "./state-codec/test-support.ts";

import type { DocumentKind } from "./state-model.ts";

interface Summary {
  readonly id: string;
  readonly domain: string;
  readonly completed: string;
  readonly summary: string;
  readonly started?: string;
  readonly outcome?: "completed" | "parked";
}

const script = resolve(import.meta.dirname, "state-journals.ts");
const lease = resolve(import.meta.dirname, "state-lease");
/** the fixture stream's own retrospective; the example tree already holds `state-lease`'s */
const current: Summary = {
  id: WORK,
  domain: "essential",
  started: "2026-12-02",
  completed: "2026-12-06T09:00:00Z",
  summary: "Preserve completed work.",
};

function retrospective(summary: Summary): string {
  return encodeDocument("retrospective", {
    attributes: {
      schema: "essential.state/v1",
      workId: summary.id,
      domain: summary.domain,
      started: summary.started ?? "2026-09-01",
      completed: summary.completed,
      ...(summary.outcome === undefined ? {} : { outcome: summary.outcome }),
      summary: summary.summary,
    },
    blocks: [{ prose: `# ${summary.id}` }],
  } as never);
}

function target(summary: Summary): string {
  return `journals/${summary.domain}/${summary.completed.slice(0, 10)}-${summary.id}.mdcx`;
}

function decode<Kind extends DocumentKind>(path: string, kind: Kind) {
  const result = decodeDocument(readFileSync(path, "utf8"), kind, path);
  if (result.status !== "decoded") throw new Error(JSON.stringify(result.issues));
  return result.document;
}

function snapshot(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name !== "lease.json")
        files[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return files;
}

/** the example state tree, whose stream is completed and leased, plus a retrospective outside it */
class JournalHarness {
  readonly state: string;
  readonly work: string;
  readonly input: string;
  readonly token: string;

  constructor(phase = "completed") {
    const tree = createStateTree();
    const inputs = realpathSync(mkdtempSync(join(tmpdir(), "state-journals-")));
    onTestFinished(() => rmSync(inputs, { recursive: true, force: true }));
    this.state = tree.root;
    this.work = join(this.state, `works/${WORK}`);
    this.input = join(inputs, "summary.mdcx");
    tree.write(
      `works/${WORK}/state.mdcx`,
      tree.read(`works/${WORK}/state.mdcx`).replace("phase: completed", `phase: ${phase}`),
    );
    writeFileSync(this.input, retrospective(current));
    const acquired = spawnSync(
      "/bin/bash",
      [lease, "acquire", "--work-dir", this.work, "--capability", "pm", "--session", "test"],
      { encoding: "utf8" },
    );
    expect(acquired.status, acquired.stderr).toBe(0);
    this.token = (JSON.parse(acquired.stdout) as { token: string }).token;
  }

  publish(...args: string[]) {
    const token = args.includes("--token") ? [] : ["--token", this.token];
    const result = spawnSync(
      "bun",
      [script, "publish", "--work-dir", this.work, ...token, "--summary-file", this.input, ...args],
      { encoding: "utf8", timeout: 60_000 },
    );
    return {
      status: result.status,
      payload: JSON.parse(result.stdout || "{}") as Record<string, unknown>,
    };
  }

  seed(summary: Summary, content = retrospective(summary)): string {
    const path = join(this.state, target(summary));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  }

  index() {
    return decode(join(this.state, "journals.mdcx"), "journals");
  }

  overview() {
    return decode(join(this.state, "overview.mdcx"), "overview");
  }
}

// each publication spawns state-write, the codec, and the checkpoint recorder per document
const PUBLISH_TIMEOUT = 90_000;

describe("cmd:state-journals", { timeout: PUBLISH_TIMEOUT }, () => {
  it.each(["-h", "--help"])("prints usage for %s without writing", (flag) => {
    const harness = new JournalHarness();
    const before = snapshot(harness.state);
    const result = spawnSync(script, [flag], { encoding: "utf8" });

    expect(result.status).toBe(0);
    expect(result.stderr).toContain("usage:");
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("publishes the retrospective, its index entry, and its landed entry as valid documents", () => {
    const harness = new JournalHarness();
    const result = harness.publish();

    expect(result).toMatchObject({
      status: 0,
      payload: { status: "published", work_id: WORK, target: target(current), entries: 2 },
    });
    expect(readFileSync(join(harness.state, target(current)), "utf8")).toBe(
      retrospective(current),
    );
    expect(entitiesOf(harness.index(), "journal-entry")).toEqual([
      expect.objectContaining({
        ref: `journal-2026-12-06-${WORK}`,
        attributes: expect.objectContaining({ path: target(current), domain: "essential" }),
      }),
      expect.objectContaining({ ref: "journal-2026-12-01-state-lease" }),
    ]);
    const overview = harness.overview();
    expect(entitiesOf(overview, "landed").map(({ attributes }) => attributes.entry)).toEqual([
      `journals.mdcx#journal-2026-12-06-${WORK}`,
      "journals.mdcx#journal-2026-12-01-state-lease",
    ]);
    // every non-landed block survives the refresh
    expect(entitiesOf(overview, "awaiting")).toHaveLength(1);
    expect(entitiesOf(overview, "stream-row")).toHaveLength(1);
  });

  it("should index a parked retrospective with its outcome and keep it out of the landed view, leaving one without an outcome completed", () => {
    const harness = new JournalHarness();
    writeFileSync(harness.input, retrospective({ ...current, outcome: "parked" }));

    expect(harness.publish()).toMatchObject({ status: 0, payload: { status: "published", entries: 2 } });
    const entries = entitiesOf(harness.index(), "journal-entry");
    expect(entries.find(({ ref }) => ref === `journal-2026-12-06-${WORK}`)?.attributes).toMatchObject({ outcome: "parked" });
    expect(entries.find(({ ref }) => ref === "journal-2026-12-01-state-lease")?.attributes).not.toHaveProperty("outcome");
    expect(entitiesOf(harness.overview(), "landed").map(({ ref }) => ref)).toEqual(["landed-state-lease"]);
  });

  it("should publish beside AppleDouble sidecars of journal domains and retrospectives, leaving them in place", () => {
    const harness = new JournalHarness();
    const sidecars = [
      "journals/._essential",
      "journals/essential/._2026-12-01-state-lease.mdcx",
    ];
    for (const path of sidecars) writeFileSync(join(harness.state, path), APPLE_DOUBLE);

    expect(harness.publish()).toMatchObject({ status: 0, payload: { status: "published", entries: 2 } });
    for (const path of sidecars)
      expect(readFileSync(join(harness.state, path), "utf8")).toBe(APPLE_DOUBLE);
  });

  it("republishes one stream without duplicating its history", () => {
    const harness = new JournalHarness();
    harness.publish();
    writeFileSync(harness.input, retrospective({ ...current, summary: "Revised." }));
    harness.publish();

    expect(
      entitiesOf(harness.index(), "journal-entry").filter(
        ({ attributes }) => attributes.path === target(current),
      ),
    ).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({ summary: "Revised." }) }),
    ]);
    expect(entitiesOf(harness.overview(), "landed")).toHaveLength(2);
  });

  it("keeps all history in the index, grouped by domain, and only five landed entries", () => {
    const harness = new JournalHarness();
    for (let day = 1; day <= 6; day += 1)
      harness.seed({
        id: `old-${day}`,
        domain: day % 2 ? "web" : "coding",
        completed: `2026-09-0${day}T12:00:00Z`,
        summary: `Old ${day}.`,
      });
    harness.publish();

    const entries = entitiesOf(harness.index(), "journal-entry");
    expect(entries.map(({ attributes }) => attributes.domain)).toEqual([
      "coding", "coding", "coding", "essential", "essential", "web", "web", "web",
    ]);
    expect(entitiesOf(harness.overview(), "landed").map(({ ref }) => ref)).toEqual([
      `landed-${WORK}`, "landed-state-lease", "landed-old-6", "landed-old-5", "landed-old-4",
    ]);
  });

  it.each([
    ["missing", (harness: JournalHarness) => rmSync(join(harness.work, "lease.json"))],
    ["foreign", () => undefined],
  ])("refuses a %s lease without writing", (_name, prepare) => {
    const harness = new JournalHarness();
    prepare(harness);
    const before = snapshot(harness.state);
    const result = harness.publish(..._name === "foreign" ? ["--token", "wrong"] : []);

    expect(result.status).toBe(1);
    expect(result.payload).toMatchObject({ status: "error" });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("refuses a stream that has not completed", () => {
    const harness = new JournalHarness("reviewing");

    expect(harness.publish().payload).toMatchObject({ code: "incomplete_work" });
  });

  it("refuses a legacy stream with the shared legacy_stream result and exit 6, without writing", () => {
    const harness = new JournalHarness();
    rmSync(join(harness.work, "state.mdcx"));
    writeFileSync(join(harness.work, "state.md"), "# legacy\n");
    const before = snapshot(harness.state);

    expect(harness.publish()).toMatchObject({
      status: 6,
      payload: {
        status: "legacy_stream",
        issues: [{ code: "legacy_stream", path: `works/${WORK}/state.md` }],
      },
    });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it.each([
    ["overview.md", "root overview"],
    [`works/${WORK}/state/working.md`, "stream document beside state.mdcx"],
    ["journals/essential/2026-01-01-legacy.md", "retrospective"],
  ])("publishes beside legacy %s (%s) and leaves it as written", (legacy) => {
    const harness = new JournalHarness();
    mkdirSync(dirname(join(harness.state, legacy)), { recursive: true });
    writeFileSync(join(harness.state, legacy), "# legacy\n");

    expect(harness.publish().status).toBe(0);
    expect(readFileSync(join(harness.state, legacy), "utf8")).toBe("# legacy\n");
  });

  it("refuses the publication when an unstaged document of the stream breaks the graph, without writing", () => {
    const harness = new JournalHarness();
    writeFileSync(join(harness.work, "review.mdcx"), "not mdcx\n");
    const before = snapshot(harness.state);

    expect(harness.publish()).toMatchObject({
      status: 1,
      payload: { code: "invalid_state" },
    });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("rolls the index back when a later document of the publication fails to write", () => {
    const harness = new JournalHarness();
    const domain = join(harness.state, "journals/essential");
    const index = readFileSync(join(harness.state, "journals.mdcx"), "utf8");
    const overview = readFileSync(join(harness.state, "overview.mdcx"), "utf8");

    // journals.mdcx is written first; the retrospective's folder then refuses the write
    chmodSync(domain, 0o555);
    let result: ReturnType<JournalHarness["publish"]>;
    try {
      result = harness.publish();
    } finally {
      chmodSync(domain, 0o755);
    }

    expect(result).toMatchObject({ status: 1, payload: { code: "write_failed" } });
    expect(readFileSync(join(harness.state, "journals.mdcx"), "utf8")).toBe(index);
    expect(readFileSync(join(harness.state, "overview.mdcx"), "utf8")).toBe(overview);
    expect(existsSync(join(harness.state, target(current)))).toBe(false);
  });

  it("preserves malformed existing history instead of overwriting it", () => {
    const harness = new JournalHarness();
    const path = harness.seed({ ...current, id: "broken" }, "not mdcx\n");
    const before = snapshot(harness.state);

    expect(harness.publish().payload).toMatchObject({ code: "invalid_history" });
    expect(readFileSync(path, "utf8")).toBe("not mdcx\n");
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("refuses a republication that moves the stream's domain or date", () => {
    const harness = new JournalHarness();
    harness.seed({ ...current, domain: "coding" });

    expect(harness.publish().payload).toMatchObject({ code: "identity_conflict" });
  });

  it.each([
    ["a start after completion", { ...current, started: "2026-12-07" }],
    ["another stream's retrospective", { ...current, id: "other" }],
  ])("refuses %s", (_name, summary) => {
    const harness = new JournalHarness();
    writeFileSync(harness.input, retrospective(summary));

    expect(harness.publish().payload).toMatchObject({ code: "invalid_summary" });
  });
});
