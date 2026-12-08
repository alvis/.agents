import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { encodeDocument } from "../../../../scripts/state-codec.ts";
import { registry } from "./kinds/index.ts";
import { appendSweepEvent } from "./kinds/journal.ts";
import { CONTRACT_REVISION, FIXTURE_ROOT, PLANNED_AT } from "./kinds/test-support.ts";
import { unexplainedFacts } from "./parity.ts";
import { planMigration, reportOf, retainedPath } from "./plan.ts";
import { scratch } from "./test-support.ts";

import type { MigrationPlan } from "./plan.ts";

/**
 * plans the synthetic legacy root with the real kind migrations, in a scratch copy holding the actors document
 * @returns the plan
 */
function planSyntheticRoot(edit: (stateRoot: string) => void = () => undefined, name = "plan-history"): MigrationPlan {
  const root = scratch(name);
  const stateRoot = join(root, "state");
  const backupDir = join(root, "backup");

  cpSync(FIXTURE_ROOT, stateRoot, { recursive: true });
  edit(stateRoot);
  mkdirSync(backupDir, { recursive: true });
  writeFileSync(
    join(stateRoot, "actors.mdcx"),
    encodeDocument("actors", {
      attributes: { schema: "essential.state/v1", updated: PLANNED_AT },
      blocks: [
        {
          type: "actor",
          ref: "unrecorded",
          attributes: { party: "unknown", name: "Unrecorded legacy actor" },
          body: "Stands in for actors legacy files did not name.",
        },
      ],
    }),
  );

  return planMigration({
    stateRoot,
    backupDir,
    plannedAt: PLANNED_AT,
    dependencies: { registry, parity: unexplainedFacts, appendSweepEvent, contractRevision: CONTRACT_REVISION },
  });
}

/**
 * finds one work scope of a plan
 * @param plan the plan
 * @param workId the work id
 * @returns the planned scope
 */
const scopeOf = (plan: MigrationPlan, workId: string) =>
  plan.scopes.find(({ scope }) => scope === `works/${workId}`);

describe("op:planMigration", () => {
  const plan = planSyntheticRoot();

  it("should write the approvals document and a history document for each legacy file kept as history", () => {
    const paths = scopeOf(plan, "lantern-index")?.writes.map(({ path }) => path);

    expect(paths).toEqual(
      expect.arrayContaining([
        "works/lantern-index/approvals.mdcx",
        "works/lantern-index/legacy/state.mdcx",
        "works/lantern-index/legacy/state/discovery.mdcx",
        "works/lantern-index/legacy/state/pr-monitor.mdcx",
        "works/lantern-index/legacy/state/sync.mdcx",
      ]),
    );
  });

  it("should keep a Markdown file no kind owns as a history document titled by its heading", () => {
    const notes = scopeOf(plan, "lantern-index")?.sources.find(({ path }) => path === "works/lantern-index/notes.md");

    expect(notes?.status).toBe("unsupported");
    expect(notes?.residue).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ placement: expect.objectContaining({ form: "history-node", path: "works/lantern-index/legacy/notes.mdcx", ref: "preamble-notes" }) }),
      ]),
    );
    expect(scopeOf(plan, "lantern-index")?.writes.map(({ path }) => path)).toContain("works/lantern-index/legacy/notes.mdcx");
  });

  it("should name the unrecorded actor the migrated documents link to", () => {
    expect(plan.actors?.map(({ ref }) => ref)).toEqual(["unrecorded"]);
  });

  it("should plan a parked stream as an archive scope moved out of its stream folder", () => {
    const archived = plan.scopes.find(({ scope }) => scope === "archive/harbor-sketch");

    expect(scopeOf(plan, "harbor-sketch")).toBeUndefined();
    expect(archived).toMatchObject({ type: "archive", relocatedFrom: "works/harbor-sketch", verdict: { status: "ready" } });
    expect(archived?.writes.map(({ path }) => path)).toContain("archive/harbor-sketch/state.mdcx");
  });

  it("should retain and report AppleDouble sidecars without writing a history document for them", () => {
    const sidecars = planSyntheticRoot((stateRoot) => {
      // the AppleDouble magic, then a resource-fork name a text decoder would read as prose
      writeFileSync(join(stateRoot, "works/lantern-index/._notes.md"), Buffer.from([0, 5, 22, 7, 0, 2, 0, 0]));
      writeFileSync(join(stateRoot, "works/lantern-index/._goal.md"), "Mac OS X        ATTR\n");
    }, "plan-history-sidecars");
    const scope = scopeOf(sidecars, "lantern-index");
    const sidecar = (path: string) => scope?.sources.find((source) => source.path === path);

    for (const path of ["works/lantern-index/._notes.md", "works/lantern-index/._goal.md"]) {
      expect(sidecar(path)).toMatchObject({ status: "unsupported", residue: [expect.objectContaining({ path, reason: "unsupported_document" })] });
      expect(reportOf(sidecars).residue).toContainEqual(expect.objectContaining({ path, reason: "unsupported_document" }));
      expect(retainedPath("works/lantern-index", path)).toBe(path.replace("lantern-index/", "lantern-index/artifacts/legacy-state/"));
    }
    expect(scope?.writes.map(({ path }) => path).filter((path) => path.includes("._"))).toEqual([]);
  });

  it("should block a stream with no state file before apply, because its transaction has no root to validate", () => {
    expect(scopeOf(plan, "lantern-lane")?.verdict).toEqual({
      status: "blocked",
      reason: "missing_root",
      issues: ["works/lantern-lane has no state.md, so works/lantern-lane/state.mdcx cannot be written"],
    });
  });

  it("should block a scope whose journal evidence belongs to a stream root that does not convert", () => {
    const refused = planSyntheticRoot((stateRoot) => {
      const path = join(stateRoot, "works/harbor-sketch/state.md");

      writeFileSync(path, readFileSync(path, "utf8").replace("`parked`", "`dormant`"));
    }, "plan-history-dormant");

    expect(scopeOf(refused, "harbor-sketch")?.verdict).toEqual({
      status: "blocked",
      reason: "dangling_evidence",
      issues: [expect.stringContaining("works/harbor-sketch/state.mdcx")],
    });
  });

  it("should plan a stream whose root header omits fields the completion derives, though its journal moves evidence into that root", () => {
    const completed = planSyntheticRoot((stateRoot) => {
      const path = join(stateRoot, "works/lantern-index/state.md");
      const omitted = /^- (?:Updated|Written under|Sync state): .*\n/gm;

      writeFileSync(path, readFileSync(path, "utf8").replace(omitted, ""));
    }, "plan-history-derived");
    const scope = scopeOf(completed, "lantern-index");

    expect(scope?.verdict).toEqual({ status: "ready" });
    expect(scope?.sources.find(({ path }) => path === "works/lantern-index/state.md")?.residue.filter(({ reason }) => reason === "derived_field")).toHaveLength(3);
  });
});
