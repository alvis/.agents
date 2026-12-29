import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  checkTakeSheet,
  formatPrompter,
  formatTimeline,
  parseTakeSheet,
} from "./take-sheet.ts";

import type { Line, TakeSheet } from "./take-sheet.ts";

// --- CONSTANTS --- //

/** sixty words a minute, so one word takes one second */
const TARGET = { length: 60, pace: 60 };

const HEADER = `| Line | Part | Say | Screen | Must see | Camera | Seconds |
| --- | --- | --- | --- | --- | --- | --- |`;

const SHEET = `# Demo

${HEADER}
| 1 | open | Still looking for it? | — | — | face | 4 |
| 2 | result | [beat] Here it is. | The report | "Done" | screen | 5 |
| 3 | path | — | Drops a file | The count | screen | 6 |
| 4 | ask | Try yours. | — | — | face | 3 |

## Other wordings

| Line | Say |
| --- | --- |
| 1 | Where did it go? |
`;

const EXAMPLE = join(import.meta.dirname, "../examples/take-sheet.md");

// --- HELPERS --- //

/**
 * builds a line that passes every check.
 * @param overrides fields the case is about
 * @returns complete line
 */
const line = (overrides: Partial<Line>): Line => ({
  id: "2",
  part: "result",
  say: "Here it is",
  screen: "The report",
  mustSee: "Done",
  camera: "screen",
  seconds: 5,
  ...overrides,
});

/**
 * wraps lines into a sheet without other wordings.
 * @param lines whole script
 * @returns the sheet
 */
const sheet = (...lines: Line[]): TakeSheet => ({ lines, wordings: [] });

// --- TEST SUITES --- //

describe("fn:parseTakeSheet", () => {
  it("should read lines and other wordings with a dash as nothing", () => {
    const result = parseTakeSheet(SHEET);

    expect(result.lines).toHaveLength(4);
    expect(result.lines[0]).toEqual({
      id: "1",
      part: "open",
      say: "Still looking for it?",
      screen: "",
      mustSee: "",
      camera: "face",
      seconds: 4,
    });
    expect(result.lines[2]?.say).toBe("");
    expect(result.wordings).toEqual([{ line: "1", say: "Where did it go?" }]);
  });

  it("should keep an escaped bar inside its cell", () => {
    const result = parseTakeSheet(
      `${HEADER}\n| 1 | result | Yes | A \\| B | B \\| | screen | 2 |`,
    );

    expect(result.lines[0]).toMatchObject({ screen: "A | B", mustSee: "B |" });
  });

  it.each([
    ["no script", "# Nothing here", /no script table/],
    ["a script without lines", HEADER, /no script table/],
    [
      "a missing column",
      "| Line | Say | Seconds |\n| --- | --- | --- |\n| 1 | Hi | 2 |",
      /no column Part, Screen, Must see, Camera/,
    ],
    [
      "an unescaped bar",
      `${HEADER}\n| 1 | open | Yes | or | no | — | — | face | 2 |`,
      /9 cells instead of 7/,
    ],
    [
      "a line without a number",
      `${HEADER}\n| | open | Yes | — | — | face | 2 |`,
      /no number/,
    ],
    [
      "a repeated number",
      `${HEADER}\n| 1 | open | Yes | — | — | face | 2 |\n| 1 | ask | No | — | — | face | 2 |`,
      /line 1 appears twice/,
    ],
    [
      "an unknown part",
      `${HEADER}\n| 1 | intro | Yes | — | — | face | 2 |`,
      /Part is "intro"/,
    ],
    [
      "an unknown camera",
      `${HEADER}\n| 1 | open | Yes | — | — | drone | 2 |`,
      /Camera is "drone"/,
    ],
    [
      "an empty length",
      `${HEADER}\n| 1 | open | Yes | — | — | face | |`,
      /Seconds is ""/,
    ],
    [
      "a wording for no line",
      `${SHEET}| 9 | Lost words |`,
      /line 9, which is not in the script/,
    ],
  ])("should refuse %s", (_, text, message) => {
    expect(() => parseTakeSheet(text)).toThrow(message);
  });
});

describe("fn:checkTakeSheet", () => {
  it("should find nothing in a script that fits", () => {
    const result = checkTakeSheet(parseTakeSheet(SHEET), TARGET);

    expect(result).toEqual([]);
  });

  it("should leave a cue out of the words", () => {
    const result = checkTakeSheet(
      sheet(line({ say: "one two three four five [and a smile]" })),
      TARGET,
    );

    expect(result).toEqual([]);
  });

  it.each([
    ["words", "one two three four five six"],
    ["words with a pause", "one two three [beat] four five"],
  ])("should report %s that do not fit their time", (_, say) => {
    const result = checkTakeSheet(sheet(line({ say })), TARGET);

    expect(result).toEqual([
      { line: "2", message: expect.stringContaining("6 s of speech in 5 s") },
    ]);
  });

  it("should count words in a language written without spaces", () => {
    const result = checkTakeSheet(
      sheet(line({ say: "這是上個月的所有收據", seconds: 2 })),
      TARGET,
    );

    expect(result).toEqual([
      { line: "2", message: expect.stringContaining("cut words") },
    ]);
  });

  it("should hold other wordings to the time of their line", () => {
    const result = checkTakeSheet(
      {
        lines: [line({})],
        wordings: [{ line: "2", say: "one two three four five six" }],
      },
      TARGET,
    );

    expect(result).toEqual([
      { line: "2", message: expect.stringMatching(/^other wording: 6 s/) },
    ]);
  });

  it.each<[string, Partial<Line>, RegExp]>([
    [
      "a line too long for one picture",
      { say: "a b c d e f g h i j k", seconds: 12 },
      /split it/,
    ],
    ["a digit in the words", { say: "All 412" }, /way it is said/],
    ["a symbol in the words", { say: "Half the $" }, /way it is said/],
    ["a screen with nothing to see", { mustSee: "" }, /what must be seen/],
  ])("should report %s", (_, overrides, message) => {
    const result = checkTakeSheet(sheet(line(overrides)), TARGET);

    expect(result).toEqual([
      { line: "2", message: expect.stringMatching(message) },
    ]);
  });

  it("should report a face that hides what must be seen", () => {
    const result = checkTakeSheet(
      sheet(line({ id: "1", seconds: 20 }), line({ camera: "face" })),
      TARGET,
    );

    expect(result).toEqual([
      { line: "2", message: expect.stringContaining("hides the screen") },
    ]);
  });

  it("should report a script that runs over its length", () => {
    const result = checkTakeSheet(sheet(line({ seconds: 61 })), TARGET);

    expect(result).toEqual([
      { line: "all", message: expect.stringContaining("runs 61 s") },
    ]);
  });

  it("should report a script that never shows the result", () => {
    const result = checkTakeSheet(sheet(line({ part: "path" })), TARGET);

    expect(result).toEqual([
      { line: "all", message: expect.stringContaining("no result line") },
    ]);
  });

  it("should report a result that waits for the second half", () => {
    const result = checkTakeSheet(
      sheet(line({ id: "1", part: "path" }), line({})),
      TARGET,
    );

    expect(result).toEqual([
      { line: "all", message: expect.stringContaining("at 0:05") },
    ]);
  });

  it.each<Partial<Line>>([{ camera: "face", mustSee: "" }, { camera: "card" }])(
    "should report a product hidden for half the time by $camera",
    (hidden) => {
      const other = line({ id: "1", screen: "", ...hidden });

      const result = checkTakeSheet(sheet(line({}), other), TARGET);

      expect(result).toEqual([
        { line: "all", message: expect.stringContaining("50 %") },
      ]);
    },
  );
});

describe("fn:formatTimeline", () => {
  it("should give each line its start and the whole script a summary", () => {
    const rows = formatTimeline(parseTakeSheet(SHEET), TARGET).split("\n");

    expect(rows[2]).toMatch(/^0:09 +3 +path +screen +0 s of speech in 6 s$/);
    expect(rows.at(-1)).toBe(
      "total 0:18 of 1:00 · result from 0:04 · product on screen 61 %",
    );
  });

  it("should say when no line shows the result", () => {
    const result = formatTimeline(sheet(line({ part: "path" })), TARGET);

    expect(result).toContain("result from nowhere");
  });
});

describe("fn:formatPrompter", () => {
  it("should group spoken lines by set-up with their other wordings", () => {
    const result = formatPrompter(parseTakeSheet(SHEET));

    expect(result.split("\n\n")).toEqual([
      "=== ON CAMERA ===",
      "[1]\nStill looking for it?",
      "[1, another wording]\nWhere did it go?",
      "[4]\nTry yours.",
      "=== VOICE ONLY ===",
      "[2]\n[beat] Here it is.",
    ]);
  });

  it("should read an inset on camera and leave out an empty group", () => {
    const result = formatPrompter(sheet(line({ camera: "inset" })));

    expect(result).toBe("=== ON CAMERA ===\n\n[2]\nHere it is");
  });
});

describe("take-sheet command", () => {
  const run = (
    ...args: string[]
  ): { status: number | null; output: string } => {
    const { status, stdout, stderr } = spawnSync(
      "bun",
      ["run", join(import.meta.dirname, "take-sheet.ts"), ...args],
      { encoding: "utf8" },
    );
    return { status, output: stdout + stderr };
  };

  it("should pass the example the skill shows", () => {
    const result = run("check", EXAMPLE, "--length", "60");

    expect(result.status).toBe(0);
  });

  it("should exit 1 and name the line to fix", () => {
    const folder = mkdtempSync(join(tmpdir(), "take-sheet-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, "sheet.md");
    writeFileSync(
      path,
      SHEET.replace("Here it is.", "Here it is at long last."),
    );

    const result = run("check", path, "--length", "60", "--pace", "60");

    expect(result.status).toBe(1);
    expect(result.output).toContain("line 2: 7 s of speech in 5 s");
    expect(result.output).toContain("1 to fix");
  });

  it("should print the words for a teleprompter", () => {
    const result = run("prompter", EXAMPLE);

    expect(result).toEqual({
      status: 0,
      output: `${formatPrompter(parseTakeSheet(readFileSync(EXAMPLE, "utf8")))}\n`,
    });
  });

  it("should explain itself when asked", () => {
    const result = run("--help");

    expect(result.status).toBe(0);
    expect(result.output).toContain("usage:");
  });

  it.each([
    ["an unknown action", ["play", EXAMPLE], "usage:"],
    ["no file", ["check"], "usage:"],
    ["a file that is not there", ["prompter", "missing.md"], "cannot read"],
    ["no length", ["check", EXAMPLE], "--length needs"],
    [
      "a pace of zero",
      ["check", EXAMPLE, "--length", "60", "--pace", "0"],
      "--pace needs",
    ],
  ])("should exit 2 on %s", (_, args, message) => {
    const result = run(...args);

    expect(result.status).toBe(2);
    expect(result.output).toContain(message);
  });
});
