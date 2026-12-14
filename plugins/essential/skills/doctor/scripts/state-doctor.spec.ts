import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runStateDoctor } from "./state-doctor.ts";
import { APPLE_DOUBLE } from "../../../scripts/state-codec/test-support.ts";
import {
  checks,
  daysAgo,
  runDoctor,
  StateRoot,
  stream,
} from "./test-support.ts";

const ID = "atlas-billing";

describe("state-doctor scope and output", () => {
  it.each([
    [[], "required"],
    [["--work-dir"], "requires a directory"],
    [["--work-dir", "/a", "--state-dir", "/b"], "exclusive"],
    [["--work-dir", "/a", "--fix"], "unknown argument"],
  ])("refuses usage %j with exit 2", (args, message) => {
    const run = runDoctor(...args);

    expect(run.status).toBe(2);
    expect(run.stderr).toContain(message);
  });

  it("refuses a missing directory and a directory outside works/ and archive/", () => {
    const state = new StateRoot();
    const stray = join(state.root, "elsewhere", ID);

    mkdirSync(stray, { recursive: true });

    expect(runDoctor("--work-dir", join(state.root, "missing")).status).toBe(2);
    expect(runDoctor("--work-dir", stray).status).toBe(2);
  });

  it("prints findings as text with their offered fix, and fails only under --strict", () => {
    const workDir = stream(new StateRoot(), ID, {
      submission: {
        delivery: "coding",
        pullRequests: [
          {
            number: 1,
            url: "https://github.com/example/repository/pull/1",
            repository: "example/repository",
            head: "feat/x",
            status: "open",
          },
        ],
      },
    });
    const lenient = runDoctor("--work-dir", workDir);
    const strict = runDoctor("--work-dir", workDir, "--strict");

    expect(lenient.status).toBe(0);
    expect(lenient.stdout).toMatch(/^error: \[atlas-billing\] merge-evidence: /m);
    expect(lenient.stdout).toMatch(/^ {2}fix offered: /m);
    expect(strict.status).toBe(1);
  });

  it("says ok when nothing is found", () => {
    const run = runDoctor("--work-dir", stream(new StateRoot(), ID));

    expect(run.stdout).toBe("ok: no findings\n");
  });
});

describe("state-doctor codec findings", () => {
  it("reports a schema violation under its codec code and location", () => {
    const state = new StateRoot();
    const workDir = stream(state, ID);

    state.file(
      `works/${ID}/state/working.mdcx`,
      "---\nkind: state\ntype: working\nschema: essential.state/v1\nworkId: x\nmotion: running\n---\n# Working\n",
    );

    const run = runDoctor("--work-dir", workDir, "--json", "--strict");

    expect(run.findings.length).toBeGreaterThan(0);
    for (const finding of run.findings)
      expect(finding).toMatchObject({
        severity: "error",
        check: "schema_violation",
        path: `works/${ID}/state/working.mdcx`,
      });
    expect(run.status).toBe(1);
  });

  it("reports a dangling link as a graph violation", () => {
    const state = new StateRoot();
    const workDir = stream(state, ID);

    state.file(
      `works/${ID}/state/working.mdcx`,
      `---\nkind: state\ntype: working\nschema: essential.state/v1\nworkId: ${ID}\nfocus: F\nhandback: H\nnextAction: N\ntasks: [../state.mdcx#task-ZZZ]\n---\n# Working\n`,
    );

    expect(checks(runDoctor("--work-dir", workDir, "--json").findings)).toEqual([
      "error graph_violation",
    ]);
  });

  it("refuses legacy Markdown state and preserves native and unknown files", () => {
    const state = new StateRoot();
    const workDir = stream(state, ID);

    state.file(`works/${ID}/state/plan.md`, "# Plan\n");
    state.file(`works/${ID}/artifacts/notes.md`, "evidence\n");
    state.file(`works/${ID}/spec/contract.md`, "spec\n");
    state.file(`works/${ID}/scratch.txt`, "?\n");

    const run = runDoctor("--work-dir", workDir, "--json");

    expect(run.findings).toEqual([
      expect.objectContaining({
        severity: "info",
        check: "legacy_stream",
        path: `works/${ID}/state/plan.md`,
      }),
      expect.objectContaining({
        severity: "info",
        check: "unrecognized",
        path: `works/${ID}/scratch.txt`,
      }),
    ]);
  });

  it("should report nothing for AppleDouble sidecars of a stream's files and folders, whatever name they shadow", () => {
    const state = new StateRoot();
    const at = daysAgo(1);
    const workDir = stream(state, ID, { statusAt: [at] });

    state.overview({
      [ID]: {
        phase: "completed",
        nextAction: "Publish the contract pull request.",
        lastProgress: at.slice(0, 10),
      },
    });
    for (const path of ["._overview.mdcx", "._works", `works/._${ID}`, `works/${ID}/._state.mdcx`, `works/${ID}/._state.md`, `works/${ID}/._state`, `works/${ID}/state/._journal.mdcx`])
      state.file(path, APPLE_DOUBLE);

    expect(runDoctor("--work-dir", workDir, "--json", "--strict")).toMatchObject({ status: 0, findings: [] });
    expect(runDoctor("--state-dir", state.root, "--json", "--strict")).toMatchObject({ status: 0, findings: [] });
  });

  it("reports a stream with only a legacy root once, as a legacy stream", () => {
    const state = new StateRoot();
    const workDir = join(state.root, "works", ID);

    state.file(`works/${ID}/state.md`, "# Work state\n");

    expect(checks(runDoctor("--work-dir", workDir, "--json").findings)).toEqual([
      "info legacy_stream",
    ]);
  });

  it("reports a stream with no root at all", () => {
    const state = new StateRoot();

    state.file(`works/${ID}/goal.mdcx`, "");

    const run = runDoctor("--work-dir", join(state.root, "works", ID), "--json");

    expect(run.findings).toContainEqual(
      expect.objectContaining({ check: "graph_violation", path: `works/${ID}/state.mdcx` }),
    );
  });
});

describe("state-doctor overview rules", () => {
  it("passes an overview whose rows derive from their streams", () => {
    const state = new StateRoot();
    const at = daysAgo(1);

    stream(state, ID, { statusAt: [at] });
    state.overview({
      [ID]: {
        phase: "completed",
        nextAction: "Publish the contract pull request.",
        lastProgress: at.slice(0, 10),
      },
    });

    const run = runDoctor("--state-dir", state.root, "--json", "--strict");

    expect(run.findings).toEqual([]);
    expect(run.status).toBe(0);
  });

  it("reports row drift, stale progress, and spec links in documentations", () => {
    const state = new StateRoot();

    stream(state, ID, { statusAt: [daysAgo(1)] });
    state.overview({
      [ID]: {
        phase: "working",
        nextAction: "Publish the contract pull request.",
        lastProgress: daysAgo(5).slice(0, 10),
        documentations: [{ title: "Spec", path: `works/${ID}/spec/contract.md` }],
      },
    });

    expect(checks(runDoctor("--state-dir", state.root, "--json").findings)).toEqual([
      "error overview-documentations",
      "warning last-progress",
      "warning overview-row",
    ]);
  });

  it("reports a live stream with no row", () => {
    const state = new StateRoot();
    const at = daysAgo(1);

    stream(state, ID, { statusAt: [at] });
    stream(state, "second-stream", { statusAt: [at] });
    state.overview({
      [ID]: {
        phase: "completed",
        nextAction: "Publish the contract pull request.",
        lastProgress: at.slice(0, 10),
      },
    });

    expect(runDoctor("--state-dir", state.root, "--json").findings).toEqual([
      expect.objectContaining({ work: "second-stream", check: "overview-row" }),
    ]);
  });

  it("reports a legacy Markdown overview as a legacy stream without failing", () => {
    const state = new StateRoot();

    state.file("overview.md", "# Overview\n");

    const run = runDoctor("--state-dir", state.root, "--json");

    expect(run.findings).toEqual([
      expect.objectContaining({
        work: "state-root",
        check: "legacy_stream",
        path: "overview.md",
      }),
    ]);
    expect(run.status).toBe(0);
  });

  it("checks the state-root documents nothing in the overview links to", () => {
    const state = new StateRoot();

    state.file("backlogs.md", "# Backlogs\n");
    state.file("memories/tech-lead/MEMORY.md", "# Memory\n");
    state.file("traps.mdcx", "---\nkind: state\ntype: traps\n---\n# Traps\n");

    const run = runDoctor("--state-dir", state.root, "--json");

    expect(new Set(run.findings.map(({ check, path }) => `${check} ${path}`))).toEqual(
      new Set([
        "legacy_stream backlogs.md",
        "legacy_stream memories/tech-lead/MEMORY.md",
        "schema_violation traps.mdcx",
      ]),
    );
    expect(run.status).toBe(0);
  });

  it("reports a broken stream root reached from the overview once, under its stream", () => {
    const state = new StateRoot();

    stream(state, ID, { statusAt: [daysAgo(1)] });
    state.overview({ [ID]: { phase: "completed" } });
    state.file(`works/${ID}/state.mdcx`, "---\nkind: state\ntype: stream\n---\n");

    const codec = runDoctor("--state-dir", state.root, "--json").findings.filter(
      ({ path }) => path === `works/${ID}/state.mdcx`,
    );

    expect(codec.length).toBeGreaterThan(0);
    expect(new Set(codec.map(({ message }) => message)).size).toBe(codec.length);
    expect(codec.every(({ work }) => work === ID)).toBe(true);
  });
});

describe("state-doctor lease rules", () => {
  /** a lease that expires an hour from now, merged with the given fields */
  const lease = (fields: Record<string, unknown>): string =>
    JSON.stringify({ expires_at_epoch: Math.floor(Date.now() / 1000) + 3600, ...fields });

  it.each([
    ["a current lease", lease({ state_revision: 7 }), []],
    ["a lease ahead of the root revision", lease({ state_revision: 8 }), ["error lease"]],
    ["an expired lease", lease({ expires_at_epoch: 1 }), ["warning lease"]],
    ["JSON that is not an object", "null", ["error lease"]],
    ["a digit-string state revision ahead of the root", lease({ state_revision: "8" }), ["error lease"]],
    ["a state revision that is not an integer", lease({ state_revision: "seven" }), ["error lease"]],
    ["text that is not JSON", "{", ["error lease"]],
  ])("reports %s by its lease findings", (_, content, expected) => {
    const state = new StateRoot();
    const workDir = stream(state, ID);

    state.file(`works/${ID}/lease.json`, content);

    const run = runDoctor("--work-dir", workDir, "--json");

    expect({ status: run.status, checks: checks(run.findings) }).toEqual({
      status: 0,
      checks: expected,
    });
  });
});

describe("state-doctor exit codes", () => {
  it("lists legacy stream state without failing, even under --strict", () => {
    const state = new StateRoot();
    const workDir = stream(state, ID);

    state.file(`works/${ID}/state/plan.md`, "# Plan\n");

    const run = runDoctor("--work-dir", workDir, "--strict");

    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/^info: \[atlas-billing\] legacy_stream: /m);
  });
});

describe("fn:runStateDoctor", () => {
  it("should return the findings as data and print nothing", () => {
    const written: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);

    process.stdout.write = ((chunk: string) => (written.push(String(chunk)), true)) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string) => (written.push(String(chunk)), true)) as typeof process.stderr.write;

    try {
      const state = new StateRoot();
      const clean = runStateDoctor("work", stream(state, ID));
      const missing = runStateDoctor("work", join(state.root, "missing"));
      const stray = join(state.root, "elsewhere", ID);

      mkdirSync(stray, { recursive: true });

      expect(clean).toEqual({ findings: [] });
      expect(missing).toEqual({ error: `not a directory: ${join(state.root, "missing")}` });
      expect(runStateDoctor("work", stray)).toEqual({ error: expect.stringContaining("is not a works/<work-id>") });
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }

    expect(written).toEqual([]);
  });
});
