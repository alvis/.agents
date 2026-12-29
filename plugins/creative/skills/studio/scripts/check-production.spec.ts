import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  checkProduction,
  formatShots,
  parseProduction,
} from "./check-production.ts";

import type { Clip, Cut, Production, Shot } from "./check-production.ts";

// --- CONSTANTS --- //

const SCRIPT = join(import.meta.dirname, "check-production.ts");

const TEMPLATE = join(import.meta.dirname, "../templates/production.md");

const HEADER = `| Shot | Frames | Made by | File | Status | Checked by |
| --- | --- | --- | --- | --- | --- |`;

const PLAN = `---
fps: 24            # one rate for every shot
size: 1920x1080
duration: 2 s
film: out/film.mp4
---

# Lantern

${HEADER}
| S01 | 0–23 | creative:animation | work/S01.mp4 | accepted | helper |
| S02 | 24-47 | creative:motion-design | — | planned | — |

| From | To | Carries across | Result | Frames compared |
| --- | --- | --- | --- | --- |
| S01 | S02 | the lantern | unchecked | — |
`;

/** a one-second shot at the size and rate of the plan */
const CLIP: Clip = { frames: 24, fps: 24, width: 1920, height: 1080 };

// --- HELPERS --- //

/**
 * builds an accepted one-second shot
 * @param overrides fields the case is about
 * @returns complete shot
 */
const shot = (overrides: Partial<Shot>): Shot => ({
  id: "S01",
  start: 0,
  end: 23,
  maker: "creative:animation",
  file: "work/S01.mp4",
  status: "accepted",
  checker: "helper",
  ...overrides,
});

/** second accepted shot, which follows the first without a gap */
const second = shot({ id: "S02", start: 24, end: 47, file: "work/S02.mp4" });

/** cut between the two shots that passed its check */
const passedCut: Cut = {
  from: "S01",
  to: "S02",
  result: "pass",
  evidence: "checks/S01-S02.png",
};

/**
 * builds a finished two-shot film that passes every check
 * @param overrides fields the case is about
 * @returns complete production
 */
const production = (overrides: Partial<Production> = {}): Production => ({
  fps: 24,
  width: 1920,
  height: 1080,
  frames: 48,
  film: "out/film.mp4",
  shots: [shot({}), second],
  cuts: [passedCut],
  ...overrides,
});

/**
 * answers for files as if the whole production had been rendered
 * @param path file to look at
 * @returns the film for its path, otherwise a one-second shot
 */
const probe = (path: string): Clip =>
  path === "out/film.mp4" ? { ...CLIP, frames: 48 } : CLIP;

/**
 * answers when a file last changed, as if every cut had been compared after its shots were made
 * @param path file to look at
 * @returns a later time for the pictures of cuts
 */
const modifiedAt = (path: string): number =>
  path.startsWith("checks/") ? 2 : 1;

/**
 * writes a production folder with a stand-in ffprobe that answers with the content of the file it is given, and only
 * when it is asked to count frames
 * @param plan Markdown of the plan
 * @param files measured streams by path
 * @returns the folder, and the PATH that holds the stand-in
 */
const writeFolder = (
  plan: string,
  files: Readonly<Record<string, string>> = {},
): { root: string; path: string } => {
  const root = mkdtempSync(join(tmpdir(), "studio-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ["bin", "work", "out", "checks"])
    mkdirSync(join(root, folder));
  writeFileSync(join(root, "production.md"), plan);
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(root, path), content);
  }
  const ffprobe = join(root, "bin/ffprobe");
  writeFileSync(
    ffprobe,
    '#!/bin/sh\ncase "$*" in *-count_frames*) ;; *) exit 1 ;; esac\nfor last; do :; done\ngrep -q broken "$last" && exit 1\ncat "$last"\n',
  );
  chmodSync(ffprobe, 0o755);

  return { root, path: `${join(root, "bin")}:${process.env["PATH"] ?? ""}` };
};

/**
 * writes what ffprobe prints for a clip that stores two frames it never shows, as one cut without re-encoding does
 * @param frames pictures the clip shows
 * @param rotation degrees a player turns it by
 * @returns ffprobe JSON
 */
const measured = (frames: number, rotation = 0): string =>
  JSON.stringify({
    streams: [
      {
        nb_read_packets: String(frames + 2),
        nb_read_frames: String(frames),
        avg_frame_rate: "24/1",
        width: 1920,
        height: 1080,
        ...(rotation && { side_data_list: [{ rotation }] }),
      },
    ],
  });

/** the plan once both shots and the cut between them are done */
const FINISHED_PLAN = PLAN.replace(
  "| — | planned | — |",
  "| work/S02.mp4 | accepted | its maker |",
).replace("| unchecked | — |", "| pass | checks/S01-S02.png |");

/** files the finished plan names, with the picture of the cut written last */
const FINISHED_FILES = {
  "work/S01.mp4": measured(24),
  "work/S02.mp4": measured(24),
  "out/film.mp4": measured(48),
  "checks/S01-S02.png": "picture",
};

/**
 * runs the script as a user does
 * @param args arguments after the script name
 * @param path PATH the script finds ffprobe on
 * @returns exit code and printed text
 */
const runScript = (
  args: readonly string[],
  path = process.env["PATH"],
): { code: number | null; stdout: string; stderr: string } => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [SCRIPT, ...args],
    { encoding: "utf8", env: { ...process.env, PATH: path } },
  );

  return { code: status, stdout, stderr };
};

// --- TEST SUITES --- //

describe("fn:parseProduction", () => {
  it("should read the film settings, shots, and cuts with a dash as nothing", () => {
    const result = parseProduction(PLAN);

    expect(result).toEqual({
      fps: 24,
      width: 1920,
      height: 1080,
      frames: 48,
      film: "out/film.mp4",
      shots: [
        shot({}),
        {
          id: "S02",
          start: 24,
          end: 47,
          maker: "creative:motion-design",
          file: "",
          status: "planned",
          checker: "",
        },
      ],
      cuts: [{ from: "S01", to: "S02", result: "unchecked", evidence: "" }],
    });
  });

  it("should read a broadcast rate written as a fraction", () => {
    const result = parseProduction(
      PLAN.replace("fps: 24 ", "fps: 24000/1001 "),
    );

    expect(result.fps).toBeCloseTo(23.976, 3);
    expect(result.frames).toBe(48);
  });

  it("should read the template once its placeholders are filled", () => {
    const [, plan = ""] =
      /```markdown\n([\s\S]*?)\n```/.exec(readFileSync(TEMPLATE, "utf8")) ?? [];

    const result = parseProduction(plan);

    expect(
      checkProduction(result, {
        probe: () => undefined,
        modifiedAt,
        isFinal: false,
      }),
    ).toEqual([]);
  });

  it.each([
    ["a missing setting", PLAN.replace("size: 1920x1080\n", ""), /size/],
    ["a rate that is no number", PLAN.replace("fps: 24", "fps: film"), /fps/],
    ["a length of nothing", PLAN.replace("2 s", "0 s"), /duration/],
    ["no front matter", HEADER, /fps/],
    ["no shot table", PLAN.replaceAll("Shot |", "Scene |"), /no shot table/],
    [
      "a missing column",
      PLAN.replace("Checked by", "Notes"),
      /no column Checked by/,
    ],
    [
      "an unescaped bar",
      PLAN.replace("| helper |", "| helper | two |"),
      /7 cells instead of 6/,
    ],
    ["a shot without a name", PLAN.replace("| S02 | 24", "| | 24"), /no name/],
    ["a repeated shot", PLAN.replace("| S02 | 24", "| S01 | 24"), /twice/],
    ["frames that are no range", PLAN.replace("24-47", "24"), /S02: Frames/],
    ["an unknown status", PLAN.replace("planned", "done"), /S02: Status/],
    [
      "an unknown cut result",
      PLAN.replace("| unchecked |", "| fine |"),
      /S01 to S02: Result/,
    ],
  ])("should refuse %s", (_, text, message) => {
    expect(() => parseProduction(text)).toThrow(message);
  });
});

describe("fn:checkProduction", () => {
  it("should find nothing in a finished film", () => {
    const result = checkProduction(production(), {
      probe,
      modifiedAt,
      isFinal: true,
    });

    expect(result).toEqual([]);
  });

  it.each<[string, Partial<Production>, string, RegExp]>([
    [
      "a gap",
      { shots: [shot({}), { ...second, start: 30 }] },
      "S02",
      /frames 24 to 29 belong to no shot/,
    ],
    [
      "a gap before the first shot",
      { shots: [shot({ start: 2 }), second] },
      "S01",
      /frames 0 to 1 belong to no shot/,
    ],
    [
      "an overlap",
      { shots: [shot({}), { ...second, start: 23 }] },
      "S02",
      /frame 23 is already in the shot before/,
    ],
    [
      "a range that runs backwards",
      { shots: [shot({ start: 23, end: 0 }), second] },
      "S01",
      /ends before it starts/,
    ],
    ["a wrong total", { frames: 72 }, "film", /ends at frame 47, not 71/],
    [
      "a shot nobody makes",
      { shots: [shot({ maker: "" }), second] },
      "S01",
      /no maker/,
    ],
    [
      "a file two shots share",
      { shots: [shot({}), { ...second, file: "./work/S01.mp4" }] },
      "S02",
      /also the file of S01/,
    ],
    [
      "an accepted shot without a file",
      { shots: [shot({ file: "" }), second] },
      "S01",
      /is accepted without a file/,
    ],
    [
      "an accepted shot nobody watched",
      { shots: [shot({ checker: "" }), second] },
      "S01",
      /accepted without saying who watched it/,
    ],
    [
      "a cut between shots that are not neighbours",
      { cuts: [passedCut, { ...passedCut, from: "S02", to: "S01" }] },
      "S02 to S01",
      /are not neighbours/,
    ],
    [
      "a cut that passed without frames",
      { cuts: [{ ...passedCut, evidence: "" }] },
      "S01 to S02",
      /passed without naming the frames compared/,
    ],
  ])("should report %s", (_, overrides, where, message) => {
    const result = checkProduction(production(overrides), {
      probe,
      modifiedAt,
      isFinal: false,
    });

    expect(result).toContainEqual({
      where,
      message: expect.stringMatching(message),
    });
  });

  it.each<[string, Clip | undefined, RegExp]>([
    ["a missing file", undefined, /missing or holds no picture/],
    [
      "a file of the wrong length",
      { ...CLIP, frames: 25 },
      /25 frames, not 24/,
    ],
    ["a file at another rate", { ...CLIP, fps: 30 }, /30 fps, not 24/],
    [
      "a file of another size",
      { ...CLIP, width: 1080, height: 1920 },
      /1080x1920, not 1920x1080/,
    ],
  ])("should report %s", (_, clip, message) => {
    const result = checkProduction(
      production({ shots: [shot({ status: "unchecked" }), second] }),
      {
        probe: (path) => (path === "work/S01.mp4" ? clip : CLIP),
        modifiedAt,
        isFinal: false,
      },
    );

    expect(result).toEqual([
      { where: "S01", message: expect.stringMatching(message) },
    ]);
  });

  it.each<[string, (path: string) => number | undefined, RegExp]>([
    [
      "whose picture is missing",
      (path) => (path.startsWith("checks/") ? undefined : 1),
      /checks\/S01-S02\.png does not exist/,
    ],
    [
      "compared before a shot was made again",
      (path) => (path === "work/S02.mp4" ? 3 : modifiedAt(path)),
      /checks\/S01-S02\.png is older than work\/S02\.mp4/,
    ],
  ])("should report a passed cut %s", (_, changed, message) => {
    const result = checkProduction(production(), {
      probe,
      modifiedAt: changed,
      isFinal: false,
    });

    expect(result).toEqual([
      { where: "S01 to S02", message: expect.stringMatching(message) },
    ]);
  });

  it("should leave the files of unfinished shots alone", () => {
    const result = checkProduction(
      production({
        shots: [
          shot({ status: "planned", file: "", checker: "" }),
          { ...second, status: "making", checker: "" },
        ],
        cuts: [],
      }),
      {
        probe: () => undefined,
        modifiedAt,
        isFinal: false,
      },
    );

    expect(result).toEqual([]);
  });

  it.each<[string, Partial<Production>, string, RegExp]>([
    [
      "a shot that is not accepted",
      { shots: [shot({ status: "unchecked" }), second] },
      "S01",
      /is unchecked, not accepted/,
    ],
    ["a cut nobody compared", { cuts: [] }, "S01 to S02", /was never compared/],
    [
      "a failed cut",
      { cuts: [{ ...passedCut, result: "fail" }] },
      "S01 to S02",
      /is fail, not pass/,
    ],
    ["an unnamed film", { film: "" }, "film", /names no finished film/],
    [
      "a film of the wrong length",
      { film: "out/short.mp4" },
      "film",
      /24 frames, not 48/,
    ],
  ])("should hold back delivery for %s", (_, overrides, where, message) => {
    const plan = production(overrides);

    expect(checkProduction(plan, { probe, modifiedAt, isFinal: true })).toEqual(
      [{ where, message: expect.stringMatching(message) }],
    );
    expect(
      checkProduction(plan, { probe, modifiedAt, isFinal: false }),
    ).toEqual([]);
  });
});

describe("fn:formatShots", () => {
  it("should show when each shot starts, how long it runs, and what is left", () => {
    const result = formatShots(parseProduction(PLAN));

    expect(result.split("\n")).toEqual([
      "S01    0.00 s  1.00 s  accepted   creative:animation, checked by helper",
      "S02    1.00 s  1.00 s  planned    creative:motion-design",
      "1 of 2 shots accepted · 0 of 1 cuts passed",
    ]);
  });
});

describe("cmd:check-production", () => {
  it("should pass a plan whose finished shots are what it says", () => {
    const { root, path } = writeFolder(PLAN, { "work/S01.mp4": measured(24) });

    const result = runScript([join(root, "production.md")], path);

    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("plan holds together");
  });

  it("should measure files beside the plan and exit 1 on findings", () => {
    const { root, path } = writeFolder(PLAN, { "work/S01.mp4": measured(23) });

    const result = runScript([join(root, "production.md")], path);

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("S01: work/S01.mp4 has 23 frames, not 24");
    expect(result.stdout).toContain("1 to fix");
  });

  it("should measure the size a viewer sees when a clip is turned", () => {
    const { root, path } = writeFolder(PLAN, {
      "work/S01.mp4": measured(24, -90),
    });

    const result = runScript([join(root, "production.md")], path);

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("is 1080x1920, not 1920x1080");
  });

  it("should pass a finished film that matches its plan", () => {
    const { root, path } = writeFolder(FINISHED_PLAN, FINISHED_FILES);

    const result = runScript([join(root, "production.md"), "--final"], path);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("shots, cuts, and film match the plan");
  });

  it("should hold back a film whose shot changed after its cut was compared", () => {
    const { root, path } = writeFolder(FINISHED_PLAN, FINISHED_FILES);
    const earlier = new Date("2026-01-01T00:00:00Z");
    utimesSync(join(root, "checks/S01-S02.png"), earlier, earlier);

    const result = runScript([join(root, "production.md"), "--final"], path);

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("is older than work/S01.mp4");
  });

  it.each([
    ["a missing file", {}],
    ["a file ffprobe cannot read", { "work/S01.mp4": "broken" }],
    ["a file without a picture", { "work/S01.mp4": '{"streams":[]}' }],
  ])("should report %s", (_, files) => {
    const { root, path } = writeFolder(PLAN, files);

    const result = runScript([join(root, "production.md")], path);

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("missing or holds no picture");
  });

  it("should say when ffprobe is not installed", () => {
    const { root } = writeFolder(PLAN, { "work/S01.mp4": measured(24) });

    const result = runScript([join(root, "production.md")], join(root, "work"));

    expect(result.code).toBe(2);
    expect(result.stderr).toContain("ffprobe");
  });

  it("should print how to use it on request", () => {
    const result = runScript(["--help"]);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("usage:");
  });

  it.each([
    ["no plan", [], "usage:"],
    ["a plan that is not there", ["/nowhere/production.md"], "cannot check"],
    ["an unknown option", ["plan.md", "--fast"], "cannot check"],
  ])("should exit 2 for %s", (_, args, message) => {
    const result = runScript(args);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
  });
});
