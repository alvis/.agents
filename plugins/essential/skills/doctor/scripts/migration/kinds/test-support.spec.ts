import { describe, expect, it } from "vitest";

import {
  entitiesOf,
  StateValidationFailure,
} from "../../../../../scripts/state-codec.ts";
import { readLegacyMarkdown } from "../legacy-markdown.ts";
import { context, fixture, legacy, PLANNED_AT, runMigration } from "./test-support.ts";

import type { KindMigration } from "../contract.ts";

const TRAPS = legacy("traps.md", "# Traps\n\n## stale-lock\n\n## slow-sync\n");

/**
 * a minimal traps migration: one trap per level-2 heading
 * @param keep which headings reach the document
 * @param ref how a heading becomes a ref
 * @returns the migration
 */
const trapsMigration = (
  keep: (title: string) => boolean = () => true,
  ref: (title: string) => string = (title) => `trap-${title}`,
): KindMigration<"traps"> => ({
  kind: "traps",
  convert: (document, scope) => {
    const titles = readLegacyMarkdown(document)
      .sections.filter((section) => section.level === 2)
      .map((section) => section.title);
    const evidence = {
      summary: "Recorded in the legacy file",
      locator: { uri: scope.retainedPath(document.path), hash: document.sha256 },
      inputs: [{ uri: scope.retainedPath(document.path), hash: document.sha256 }],
    };

    return {
      status: "converted",
      kind: "traps",
      input: {
        attributes: { schema: "essential.state/v1" },
        blocks: titles.filter(keep).map((title) => ({
          type: "trap",
          ref: ref(title),
          attributes: {
            symptom: title,
            cause: title,
            action: title,
            verifiedAt: scope.plannedAt,
            evidence: [evidence],
          },
        })),
      },
      residue: [],
    };
  },
  legacyFacts: (document) => ({
    ids: [...document.source.matchAll(/^## (\S+)$/gm)].map(([, name]) => `trap:${name}`),
    statuses: [],
    edges: [],
    evidence: [],
    links: [],
  }),
  convertedFacts: (document) => ({
    ids: entitiesOf(document, "trap").map((block) => `trap:${block.ref.slice("trap-".length)}`),
    statuses: [],
    edges: [],
    evidence: [],
    links: [],
  }),
});

describe("fn:runMigration", () => {
  it("should return the decoded document at the .mdcx successor with no missing facts", () => {
    const run = runMigration(trapsMigration(), TRAPS);

    expect(run.status).toBe("converted");
    if (run.status !== "converted") return;
    expect(run.document.path).toBe("traps.mdcx");
    expect(entitiesOf(run.document, "trap").map((block) => block.ref)).toEqual([
      "trap-stale-lock",
      "trap-slow-sync",
    ]);
    expect(run.source.startsWith("---\n")).toBe(true);
    expect(run.unexplained).toEqual([]);
  });

  it("should report a fact the converter dropped without residue", () => {
    const run = runMigration(
      trapsMigration((title) => title !== "slow-sync"),
      TRAPS,
    );

    expect(run).toMatchObject({
      status: "converted",
      missing: { ids: ["trap:slow-sync"] },
      unexplained: ["ids trap:slow-sync"],
    });
  });

  it("should pass an unconvertible result through with its residue", () => {
    const refusal = {
      path: "traps.md",
      locator: "L1-L5",
      reason: "invalid_value",
      detail: "a required value is absent",
    } as const;
    const migration: KindMigration<"traps"> = {
      ...trapsMigration(),
      convert: () => ({ status: "unconvertible", residue: [refusal] }),
    };

    expect(runMigration(migration, TRAPS)).toEqual({
      status: "unconvertible",
      residue: [refusal],
    });
  });

  it("should throw the codec's issues when the converter's input does not encode", () => {
    const migration = trapsMigration(undefined, (title) => `wrong prefix ${title}`);

    expect(() => runMigration(migration, TRAPS)).toThrow(StateValidationFailure);
  });

  it("should convert under the plan clock the context supplies", () => {
    const run = runMigration(
      trapsMigration(),
      TRAPS,
      context({ documents: [TRAPS], plannedAt: "2026-02-01T00:00:00Z" }),
    );

    expect(run.status === "converted" && run.input.blocks[0]).toMatchObject({
      attributes: { verifiedAt: "2026-02-01T00:00:00Z" },
    });
  });
});

describe("fn:context", () => {
  it("should take the scope of a stream document's stream", () => {
    const state = legacy("works/sample-work/state.md", "# State\n\n- State role: root\n");

    expect(context({ documents: [state] }).scope).toBe("works/sample-work");
  });

  it("should take the global scope for a state-root document", () => {
    expect(context({ documents: [TRAPS] }).scope).toBe("");
  });

  it("should treat a listed document a kind accepts as migrating, and nothing else", () => {
    const goal = legacy("works/sample-work/goal.md", "# Goal\n");
    const notes = legacy("works/sample-work/state/notes.md", "# Notes\n");
    const scope = context({ documents: [goal, notes] });

    expect(scope.migrates("works/sample-work/goal.md")).toBe(true);
    expect(scope.migrates("works/sample-work/state/notes.md")).toBe(false);
    expect(scope.migrates("works/sample-work/plan.md")).toBe(false);
  });

  it("should retain a stream document inside its stream and a global one in place", () => {
    const goal = legacy("works/sample-work/goal.md", "# Goal\n");

    expect(context({ documents: [goal] }).retainedPath(goal.path)).toBe(
      "works/sample-work/artifacts/legacy-state/goal.md",
    );
    expect(context({ documents: [TRAPS] }).retainedPath("traps.md")).toBe("traps.md");
  });

  it("should default the plan clock to a fixed instant", () => {
    expect(context().plannedAt).toBe(PLANNED_AT);
  });
});

describe("fn:fixture", () => {
  it("should read a synthetic fixture with its exact bytes and hash", () => {
    const overview = fixture("overview.md");

    expect(overview.path).toBe("overview.md");
    expect(overview.source.length).toBeGreaterThan(0);
    expect(overview.sha256).toMatch(/^[a-f\d]{64}$/);
  });
});
