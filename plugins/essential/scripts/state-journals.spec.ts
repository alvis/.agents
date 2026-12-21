import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { decodeDocument, encodeDocument, entitiesOf } from "./state-codec.ts";
import { APPLE_DOUBLE, createStateTree, WORK } from "./state-codec/test-support.ts";
import { publishRetrospective } from "./state-journals.ts";
import { SessionLeases } from "./state-tools/stream-lease.ts";

import type { PublishRetrospectiveParams } from "./state-journals.ts";
import type { DocumentKind } from "./state-model.ts";
import type { StagedWrite, StateWriter, WriteResult } from "./state-transaction.ts";

interface Summary {
  readonly id: string;
  readonly domain: string;
  readonly completed: string;
  readonly summary: string;
  readonly started?: string;
  readonly outcome?: "completed" | "parked";
}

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
      else if (entry.isFile() && entry.name !== "lease.json")
        files[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return files;
}

/** writes a staged document under the state root, as a lease-verified writer would */
function apply(state: string, operation: StagedWrite): WriteResult {
  mkdirSync(dirname(join(state, operation.path)), { recursive: true });
  writeFileSync(join(state, operation.path), operation.content);

  return { status: "written" };
}

/** the example state tree, whose stream is completed and leased by an in-process holder, as the state server holds it */
class JournalHarness {
  readonly state: string;
  readonly work: string;
  readonly token: string;

  constructor(phase = "completed") {
    const tree = createStateTree();
    this.state = tree.root;
    this.work = join(this.state, `works/${WORK}`);
    tree.write(
      `works/${WORK}/state.mdcx`,
      tree.read(`works/${WORK}/state.mdcx`).replace("phase: completed", `phase: ${phase}`),
    );
    const leases = new SessionLeases("test", "pm");
    const held = leases.ensure(this.work, WORK);
    const token = leases.reveal(WORK);
    if (held.status !== "held" || token === undefined)
      throw new Error(`the fixture lease was not acquired: ${held.status}`);
    this.token = token;
  }

  /** publishes the fixture stream's retrospective, with any parameter replaced */
  publish(replacements: Partial<PublishRetrospectiveParams> = {}) {
    return publishRetrospective({
      stateRoot: this.state,
      workId: WORK,
      retrospective: retrospective(current),
      token: this.token,
      ...replacements,
    });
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

// each publication runs state-write, the codec, and the checkpoint recorder per document
const PUBLISH_TIMEOUT = 90_000;

describe("fn:publishRetrospective", { timeout: PUBLISH_TIMEOUT }, () => {
  it("should publish the retrospective, its index entry, and its landed entry as valid documents", () => {
    const harness = new JournalHarness();
    const outcome = harness.publish();

    expect(outcome).toEqual({
      status: "published",
      workId: WORK,
      target: target(current),
      entries: 2,
      generatedFiles: [target(current), "journals.mdcx", "overview.mdcx"],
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

  it("should keep every non-landed overview block exactly as it was", () => {
    const harness = new JournalHarness();
    const authored = (overview: ReturnType<JournalHarness["overview"]>) =>
      overview.blocks.filter((block) => !("type" in block && block.type === "landed"));
    const before = authored(harness.overview());

    harness.publish();

    expect(authored(harness.overview())).toEqual(before);
  });

  it("should publish the same documents whether the retrospective arrives as text or as bytes", () => {
    const text = new JournalHarness();
    const bytes = new JournalHarness();

    text.publish();
    bytes.publish({ retrospective: new TextEncoder().encode(retrospective(current)) });

    expect(snapshot(bytes.state)).toEqual(snapshot(text.state));
  });

  it("should index a parked retrospective with its outcome and keep it out of the landed view, leaving one without an outcome completed", () => {
    const harness = new JournalHarness();

    expect(
      harness.publish({ retrospective: retrospective({ ...current, outcome: "parked" }) }),
    ).toMatchObject({ status: "published", entries: 2 });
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

    expect(harness.publish()).toMatchObject({ status: "published", entries: 2 });
    for (const path of sidecars)
      expect(readFileSync(join(harness.state, path), "utf8")).toBe(APPLE_DOUBLE);
  });

  it("should republish one stream without duplicating its history", () => {
    const harness = new JournalHarness();
    harness.publish();
    harness.publish({ retrospective: retrospective({ ...current, summary: "Revised." }) });

    expect(
      entitiesOf(harness.index(), "journal-entry").filter(
        ({ attributes }) => attributes.path === target(current),
      ),
    ).toEqual([
      expect.objectContaining({ attributes: expect.objectContaining({ summary: "Revised." }) }),
    ]);
    expect(entitiesOf(harness.overview(), "landed")).toHaveLength(2);
  });

  it("should write only the documents that differ, and nothing when the publication is already in place", () => {
    const harness = new JournalHarness();
    const applied: string[] = [];
    const writer: StateWriter = (operation) => {
      applied.push(operation.path);
      return "remove" in operation ? { status: "failed", detail: "unexpected removal" } : apply(harness.state, operation);
    };

    harness.publish({ writer });
    const published = snapshot(harness.state);
    applied.length = 0;

    expect(harness.publish({ writer })).toMatchObject({ status: "published", entries: 2, generatedFiles: [] });
    expect(applied).toEqual([]);

    rmSync(join(harness.state, "journals.mdcx"));

    expect(harness.publish({ writer })).toMatchObject({ status: "published", generatedFiles: ["journals.mdcx"] });
    expect(applied).toEqual(["journals.mdcx"]);
    expect(snapshot(harness.state)).toEqual(published);
  });

  it("should keep all history in the index, grouped by domain, and only five landed entries", () => {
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
    ["missing", (harness: JournalHarness) => rmSync(join(harness.work, "lease.json")), {}],
    ["foreign", () => undefined, { token: "wrong" }],
  ])("should refuse a %s lease without writing", (_name, prepare, replacement) => {
    const harness = new JournalHarness();
    prepare(harness);
    const before = snapshot(harness.state);

    expect(harness.publish(replacement)).toMatchObject({
      status: "refused",
      code: "invalid_lease",
      written: [],
    });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("should name the retrospective already written when the lease is lost on a later document", () => {
    const harness = new JournalHarness();
    const writer: StateWriter = (operation) =>
      "remove" in operation || operation.path !== target(current)
        ? { status: "lease_lost", detail: "lease expired" }
        : apply(harness.state, operation);

    expect(harness.publish({ writer })).toMatchObject({
      status: "refused",
      code: "invalid_lease",
      written: [target(current)],
      message: expect.stringContaining(target(current)),
    });
    expect(existsSync(join(harness.state, target(current)))).toBe(true);
  });

  it("should leave the lease check to the writer, so a server's own writer publishes without a lease on disk", () => {
    const harness = new JournalHarness();
    rmSync(join(harness.work, "lease.json"));
    const applied: string[] = [];
    const writer: StateWriter = (operation) => {
      if ("remove" in operation) return { status: "failed", detail: "unexpected removal" };
      applied.push(operation.path);
      return apply(harness.state, operation);
    };

    expect(harness.publish({ token: "held-by-the-server", writer })).toMatchObject({
      status: "published",
    });
    expect(applied.sort()).toEqual(["journals.mdcx", target(current), "overview.mdcx"].sort());
    expect(existsSync(join(harness.work, "lease.json"))).toBe(false);
  });

  it("should refuse a stream that has not completed, without writing", () => {
    const harness = new JournalHarness("reviewing");
    const before = snapshot(harness.state);

    expect(harness.publish()).toMatchObject({ status: "refused", code: "incomplete_work" });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("should refuse a legacy stream with the shared legacy_stream result, without writing", () => {
    const harness = new JournalHarness();
    rmSync(join(harness.work, "state.mdcx"));
    writeFileSync(join(harness.work, "state.md"), "# legacy\n");
    const before = snapshot(harness.state);

    expect(harness.publish()).toMatchObject({
      status: "legacy_stream",
      issues: [{ code: "legacy_stream", path: `works/${WORK}/state.md` }],
    });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it.each([
    ["overview.md", "root overview"],
    [`works/${WORK}/state/working.md`, "stream document beside state.mdcx"],
    ["journals/essential/2026-01-01-legacy.md", "retrospective"],
  ])("should publish beside legacy %s (%s) and leave it as written", (legacy) => {
    const harness = new JournalHarness();
    mkdirSync(dirname(join(harness.state, legacy)), { recursive: true });
    writeFileSync(join(harness.state, legacy), "# legacy\n");

    expect(harness.publish()).toMatchObject({ status: "published" });
    expect(readFileSync(join(harness.state, legacy), "utf8")).toBe("# legacy\n");
  });

  it("should refuse the publication when an unstaged document of the stream breaks the graph, without writing", () => {
    const harness = new JournalHarness();
    writeFileSync(join(harness.work, "review.mdcx"), "not mdcx\n");
    const before = snapshot(harness.state);

    expect(harness.publish()).toMatchObject({ status: "refused", code: "invalid_state" });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("should roll the index back when a later document of the publication fails to write", () => {
    const harness = new JournalHarness();
    const domain = join(harness.state, "journals/essential");
    const index = readFileSync(join(harness.state, "journals.mdcx"), "utf8");
    const overview = readFileSync(join(harness.state, "overview.mdcx"), "utf8");

    // journals.mdcx is written first; the retrospective's folder then refuses the write
    onTestFinished(() => chmodSync(domain, 0o755));
    chmodSync(domain, 0o555);

    expect(harness.publish()).toMatchObject({
      status: "refused",
      code: "write_failed",
      unrestored: [],
    });
    expect(readFileSync(join(harness.state, "journals.mdcx"), "utf8")).toBe(index);
    expect(readFileSync(join(harness.state, "overview.mdcx"), "utf8")).toBe(overview);
    expect(existsSync(join(harness.state, target(current)))).toBe(false);
  });

  it("should name the documents a failed write could not restore", () => {
    const harness = new JournalHarness();
    const writer: StateWriter = (operation) => {
      if ("remove" in operation || operation.restore)
        return { status: "failed", detail: "cannot restore" };

      return operation.path === "overview.mdcx"
        ? { status: "failed", detail: "disk full" }
        : apply(harness.state, operation);
    };

    expect(harness.publish({ writer })).toMatchObject({
      status: "refused",
      code: "write_failed",
      unrestored: ["journals.mdcx", target(current)],
      message: expect.stringContaining(target(current)),
    });
  });

  it("should rethrow a file system failure outside the refusals and leave the state unchanged", () => {
    const harness = new JournalHarness();
    const overview = join(harness.state, "overview.mdcx");
    const before = snapshot(harness.state);

    onTestFinished(() => chmodSync(overview, 0o644));
    chmodSync(overview, 0o000);

    expect(() => harness.publish()).toThrow(/EACCES/);
    chmodSync(overview, 0o644);
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("should preserve malformed existing history instead of overwriting it", () => {
    const harness = new JournalHarness();
    const path = harness.seed({ ...current, id: "broken" }, "not mdcx\n");
    const before = snapshot(harness.state);

    expect(harness.publish()).toMatchObject({ status: "refused", code: "invalid_history" });
    expect(readFileSync(path, "utf8")).toBe("not mdcx\n");
    expect(snapshot(harness.state)).toEqual(before);
  });

  it("should refuse a republication that moves the stream's domain or date", () => {
    const harness = new JournalHarness();
    harness.seed({ ...current, domain: "coding" });

    expect(harness.publish()).toMatchObject({ status: "refused", code: "identity_conflict" });
  });

  it.each([
    ["a start after completion", { ...current, started: "2026-12-07" }],
    ["another stream's retrospective", { ...current, id: "other" }],
  ])("should refuse %s", (_name, summary) => {
    const harness = new JournalHarness();
    const before = snapshot(harness.state);

    expect(harness.publish({ retrospective: retrospective(summary) })).toMatchObject({
      status: "refused",
      code: "invalid_summary",
    });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it.each([
    ["bytes that are not UTF-8", Uint8Array.of(0xff, 0xfe, 0xfd)],
    ["text holding a lone surrogate", "\ud800"],
  ])("should refuse %s", (_name, text) => {
    const harness = new JournalHarness();
    const before = snapshot(harness.state);

    expect(harness.publish({ retrospective: text })).toMatchObject({
      status: "refused",
      code: "invalid_summary",
    });
    expect(snapshot(harness.state)).toEqual(before);
  });

  it.each<
    [string, (harness: JournalHarness) => Partial<PublishRetrospectiveParams>, string]
  >([
    ["a relative state root", () => ({ stateRoot: "relative/state" }), "unsafe_path"],
    [
      "a state root that is not normalized",
      (harness) => ({ stateRoot: `${harness.state}/` }),
      "unsafe_path",
    ],
    ["a Work ID that is not a slug", () => ({ workId: "../escape" }), "invalid_work_id"],
    ["a stream that does not exist", () => ({ workId: "no-such-stream" }), "missing_path"],
    [
      "a stream behind a symlink",
      (harness: JournalHarness) => {
        symlinkSync(harness.work, join(harness.state, "works/linked-stream"));
        return { workId: "linked-stream" };
      },
      "unsafe_path",
    ],
  ])("should refuse %s without writing", (_name, locate, code) => {
    const harness = new JournalHarness();
    const replacement = locate(harness);
    const before = snapshot(harness.state);

    expect(harness.publish(replacement)).toMatchObject({ status: "refused", code });
    expect(snapshot(harness.state)).toEqual(before);
  });
});
