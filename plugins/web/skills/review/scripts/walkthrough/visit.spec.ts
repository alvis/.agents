import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scratchDirectory, VISIT } from "./spec-harness";
import { readVisit, videoOffset, writeVisit } from "./visit";

describe("fn:readVisit", () => {
  it("should read back the record a visit wrote", () => {
    const dir = scratchDirectory();

    writeVisit(dir, VISIT);

    expect(readVisit(dir)).toEqual(VISIT);
  });

  it("should refuse a directory that holds no visit", () => {
    expect(() => readVisit(scratchDirectory())).toThrow("not a walkthrough visit directory");
  });

  it.each([
    ["is cut short", '{"name": "desk', "name, url"],
    ["holds no record", "null", "name, url"],
    [
      "has values of the wrong type",
      JSON.stringify({ ...VISIT, network: "fast", viewport: { width: 390, height: "tall" }, picks: null }),
      "viewport, network, picks",
    ],
  ])("should name the damaged fields of a record that %s", (_, text, fields) => {
    const dir = scratchDirectory();
    writeFileSync(join(dir, "visit.json"), text);

    expect(() => readVisit(dir)).toThrow(fields);
  });
});

describe("fn:videoOffset", () => {
  it("should measure seconds from video time zero", () => {
    expect(videoOffset(VISIT, 1_002_345)).toBe(2.345);
  });
});
