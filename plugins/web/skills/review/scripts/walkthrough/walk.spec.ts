import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { FFMPEG, scratchDirectory, useTools, VISIT } from "./spec-harness";
import { writeVisit } from "./visit";
import { CliExit, main, parseArguments } from "./walk";

const CLIPS = JSON.stringify([{ visit: "/tmp/v", start: 0, end: 1, caption: "x" }]);
const START = ["start", "--visit", "v", "--out", "/tmp/w", "--url", "http://x/"];

// the test process has no clips on its standard input, which is descriptor 0
vi.mock("node:fs", async (importActual) => {
  const actual = await importActual<typeof import("node:fs")>();
  const readFile = ((path, options) => (path === 0 ? CLIPS : actual.readFileSync(path, options))) as typeof actual.readFileSync;

  return { ...actual, readFileSync: readFile } satisfies typeof import("node:fs");
});

describe("fn:parseArguments", () => {
  it("should parse a phone visit with its conditions", () => {
    expect(
      parseArguments([
        "start",
        "--visit",
        "phone",
        "--out",
        "/tmp/walks",
        "--url",
        "http://127.0.0.1:4817/",
        "--device",
        "iPhone 14",
        "--seed",
        "42",
        "--network",
        "slow",
        "--cold",
      ]),
    ).toEqual({
      command: "start",
      name: "phone",
      out: "/tmp/walks",
      url: "http://127.0.0.1:4817/",
      device: "iPhone 14",
      viewport: null,
      seed: 42,
      network: "slow",
      cold: true,
      cdp: null,
      redact: false,
    });
  });

  it("should pass every token after -- through as the browser command", () => {
    expect(
      parseArguments([
        "act",
        "--visit",
        "/tmp/walks/phone",
        "--redact",
        "--",
        "fill",
        "#pw",
        "--secret-looking-value",
      ]),
    ).toEqual({
      command: "act",
      visit: "/tmp/walks/phone",
      redact: true,
      look: false,
      browserCommand: ["fill", "#pw", "--secret-looking-value"],
    });
  });

  it("should reject a device in an attached browser, whose scale cannot be matched", () => {
    expect(() =>
      parseArguments([
        "start",
        "--visit",
        "v",
        "--out",
        "/tmp/w",
        "--url",
        "http://x/",
        "--device",
        "iPhone 14",
        "--cdp",
        "9222",
      ]),
    ).toThrow(CliExit);
  });

  it("should reject a visit with both a device and a viewport", () => {
    expect(() =>
      parseArguments([
        "start",
        "--visit",
        "v",
        "--out",
        "/tmp/w",
        "--url",
        "http://x/",
        "--device",
        "iPhone 14",
        "--viewport",
        "1440x900",
      ]),
    ).toThrow(CliExit);
  });

  it.each([
    [["dance"], "unknown command 'dance'"],
    [["stop"], "--visit is required"],
    [["stop", "v"], "unexpected argument 'v'"],
    [["stop", "--visit"], "--visit expects a value"],
    [["stop", "--visit", "--cold"], "--visit expects a value"],
    [["act", "--visit", "v"], "must follow --"],
    [["act", "--visit", "v", "--"], "must follow --"],
    [["pick", "--visit", "v", "--among", "0"], "--among must be an integer"],
    [["pick", "--visit", "v", "--among", "two"], "--among must be an integer"],
    [[...START, "--seed", "4294967296"], "--seed must be an integer"],
    [[...START, "--network", "fast"], "--network accepts only 'slow'"],
    [[...START, "--viewport", "wide"], "--viewport must be"],
  ])("should reject %j as a usage error", (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(
      expect.objectContaining({ exitCode: 2, message: expect.stringContaining(message) }),
    );
  });
});

describe("fn:main", () => {
  it.each([
    [["--help"], 0],
    [["-h"], 0],
    [[], 2],
  ])("should print the usage for %j and exit %i", async (argv, status) => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await main(argv)).toBe(status);
    expect(stderr.mock.calls).toEqual([[expect.stringContaining("walk.ts start --visit")]]);
  });

  it("should cut the frames of a stopped visit and print their index", async () => {
    useTools({ ffmpeg: FFMPEG });
    const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
    const visit = scratchDirectory();
    writeVisit(visit, { ...VISIT, video_duration: 3 });
    writeFileSync(join(visit, "log.jsonl"), '{"event":"tap","offset":1}\n');

    expect(await main(["frames", "--visit", visit])).toBe(0);
    expect(stdout.mock.calls).toEqual([[readFileSync(join(visit, "frames.json"), "utf8").trim()]]);
  });

  it.each([
    ["a file", 58, []],
    ["standard input", 90, [[expect.stringContaining("90.0s")]]],
  ])("should cut highlights from %s and warn only when they run long", async (source, seconds, warnings) => {
    useTools({ ffmpeg: FFMPEG, ffprobe: `#!/bin/sh\necho ${seconds}\n`, magick: "#!/bin/sh\n" });
    const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const directory = scratchDirectory();
    const clips = join(directory, "clips.json");
    const out = join(directory, "highlights.mp4");
    writeFileSync(clips, CLIPS);

    const status = await main(["highlights", "--clips", source === "a file" ? clips : "-", "--out", out]);

    expect({ status, written: existsSync(out) }).toEqual({ status: 0, written: true });
    expect(stdout.mock.calls).toEqual([[out]]);
    expect(stderr.mock.calls).toEqual(warnings);
  });
});
