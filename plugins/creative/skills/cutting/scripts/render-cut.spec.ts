import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { joinSound, writeShotFilters } from "./render-cut.ts";

import type { Clip, Cover, Shot } from "./cut.ts";

const SCRIPT = join(import.meta.dirname, "render-cut.ts");

// stands in for ffmpeg: gives exactly the pictures or samples asked for, and writes the finished file from its input
const FFMPEG = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync, writeSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.LOG, JSON.stringify(args) + '\\n');
const output = args.at(-1);
const send = (bytes, value = 0) => { let sent = 0; while (sent < bytes) sent += writeSync(1, Buffer.alloc(Math.min(65536, bytes - sent), value)); };
if (output !== 'pipe:1') writeFileSync(output, args.includes('pipe:0') ? String(readFileSync(0).length) : 'written');
// pictures to compare grow lighter with every second, unless the recording is called still
else if (args.join(' ').includes('format=gray')) send(16, args.join(' ').includes('still') ? 0 : 20 * args[args.indexOf('-ss') + 1]);
else if (args.includes('f32le')) send(Number(/end_sample=(\\d+)/.exec(args.join(' '))[1]) * 8);
else {
  const [, width, height] = /scale=(\\d+):(\\d+)/.exec(args.join(' '));
  send(Number(args[args.indexOf('-frames:v') + 1]) * width * height * 1.5);
}
`;

// stands in for ffprobe: every recording is a JSON file that holds its description and the times of its pictures
const FFPROBE = `#!/usr/bin/env node
const { times, ...report } = JSON.parse(require('node:fs').readFileSync(process.argv.at(-1)));
process.stdout.write(process.argv.includes('packet=pts_time') ? times.join('\\n') : JSON.stringify(report));
`;

/** result of one run on a throwaway project */
interface Run {
  readonly status: number | null;
  readonly output: string;
  /** arguments of each ffmpeg run */
  readonly calls: string[][];
  /** folder that holds the project */
  readonly folder: string;
}

/**
 * describes a recording as ffprobe would.
 * @param video fields that differ from an ordinary camera file, null for sound alone
 * @param times seconds of its pictures
 * @returns file for the stand-in to read
 */
const describeRecording = (
  video: object | null = {},
  times: number[] = [0, 0.1, 0.2],
): string =>
  JSON.stringify({
    times,
    format: { duration: "10.0" },
    streams: [
      ...(video
        ? [
            {
              codec_type: "video",
              width: 64,
              height: 36,
              avg_frame_rate: "10/1",
              ...video,
            },
          ]
        : []),
      { codec_type: "audio" },
    ],
  });

/**
 * runs the script on a small project whose programs are stand-ins.
 * @param cut fields of the cut list to replace
 * @param options further files and arguments
 * @returns what happened
 */
function runCut(
  cut: object = {},
  options: { files?: Record<string, string>; args?: string[] } = {},
): Run {
  const folder = mkdtempSync(join(tmpdir(), "render-cut-spec-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const programs = join(folder, "bin");
  const log = join(folder, "calls.log");
  mkdirSync(programs);
  writeFileSync(join(programs, "ffmpeg"), FFMPEG, { mode: 0o755 });
  writeFileSync(join(programs, "ffprobe"), FFPROBE, { mode: 0o755 });
  const files = {
    "cam.mp4": describeRecording(),
    "cut.json": JSON.stringify({
      fps: 10,
      size: [64, 36],
      sources: { cam: { file: "cam.mp4" } },
      clips: [{ id: "a", source: "cam", in: 1, out: 3 }],
      ...cut,
    }),
    ...options.files,
  };
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(folder, name), text);
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["run", SCRIPT, "cut.json", ...(options.args ?? [])],
    {
      cwd: folder,
      encoding: "utf8",
      env: {
        ...process.env,
        LOG: log,
        PATH: `${programs}:${process.env.PATH}`,
      },
    },
  );
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[])
    : [];
  return { status, output: stdout + stderr, calls, folder };
}

describe("fn:joinSound", () => {
  it("should keep every clip at its length and room sound at its level across a join", () => {
    const lengths = [4800, 9600];
    const written: number[] = [];

    joinSound(
      lengths,
      (index) =>
        new Float32Array(((lengths[index] ?? 0) + 960) * 2).fill(
          index === 0 ? 1 : 0,
        ),
      (samples) => written.push(...samples),
    );

    // the first clip is heard alone, then falls to half its power exactly at the join, and is gone after it
    expect(written).toHaveLength((4800 + 9600) * 2);
    expect(written[2 * 2400]).toBeCloseTo(1);
    expect(written[2 * 4800]).toBeCloseTo(Math.SQRT1_2, 2);
    expect(written[2 * 5300]).toBeCloseTo(0);
  });

  it("should start and end in silence", () => {
    const written: number[] = [];

    joinSound(
      [4800],
      () => new Float32Array((4800 + 960) * 2).fill(1),
      (samples) => written.push(...samples),
    );

    expect(written[0]).toBeCloseTo(0);
    expect(written.at(-1)).toBeCloseTo(0, 1);
  });
});

describe("fn:writeShotFilters", () => {
  const clip: Clip = { id: "a", source: "cam", in: 0, out: 5 };
  const shot: Shot = { from: clip, first: 0, count: 50, elapsed: 0 };
  const source = { matrix: "bt709", size: [3840, 2160], lead: 0 } as const;
  const target = { size: [1920, 1080], fps: 10 } as const;

  it("should not crop a picture that is shown whole", () => {
    expect(writeShotFilters(shot, source, target)).not.toMatch(
      /crop|perspective/,
    );
  });

  it("should cut a still framing out of the recording's own pixels", () => {
    const filters = writeShotFilters(
      { ...shot, from: { ...clip, framing: { scale: 2, x: 1, y: 0 } } },
      source,
      target,
    );

    expect(filters).toContain("crop=1920:1080:1920:0:exact=1");
  });

  it("should hold one picture at speed 0 instead of dividing by it", () => {
    const cover: Cover = {
      source: "screen",
      in: 4,
      over: "a",
      start: 0,
      length: 5,
      speed: 0,
    };

    expect(writeShotFilters({ ...shot, from: cover }, source, target)).toMatch(
      /^trim=end_frame=1,setpts=0,tpad=stop=-1:stop_mode=clone,fps=/,
    );
  });

  it("should count a move from the start of the clip, not of the shot", () => {
    const filters = writeShotFilters(
      { ...shot, elapsed: 2, from: { ...clip, moves: [{ at: 3, scale: 2 }] } },
      source,
      target,
    );

    expect(filters).toContain("clip((on/(10)+2-3)/0.6,0,1)");
  });
});

describe("cmd:render-cut", () => {
  it("should check a cut without rendering it", () => {
    const { status, output, calls } = runCut();

    expect(output).toContain("2.00 s, 1 clips, 1 shots");
    expect(status).toBe(0);
    // only the sound at the edges is read, and nothing is written
    expect(calls.map((args) => args.at(-1))).toEqual(["pipe:1"]);
  });

  it("should exit 1 when it finds something to look at", () => {
    const words = JSON.stringify({
      words: [{ text: "wait", start: 2.5, end: 3.5 }],
    });
    const { status, output } = runCut(
      { sources: { cam: { file: "cam.mp4", words: "words.json" } } },
      { files: { "words.json": words } },
    );

    expect(output).toContain('cuts through "wait"');
    expect(status).toBe(1);
  });

  it("should compare the pictures on both sides before calling a skip a jump", () => {
    const clips = [
      { id: "a", source: "cam", in: 1, out: 3 },
      { id: "b", source: "cam", in: 5, out: 6 },
    ];
    const still = { cam: { file: "still.mp4" } };

    expect(runCut({ clips }).output).toContain("jump: ");
    expect(
      runCut(
        { clips, sources: still },
        { files: { "still.mp4": describeRecording() } },
      ).status,
    ).toBe(0);
  });

  it("should render every picture once and leave no partial file", () => {
    const { status, folder, calls } = runCut(
      {
        clips: [
          { id: "a", source: "cam", in: 1, out: 3 },
          { id: "b", source: "cam", in: 5, out: 6, framing: { scale: 1.2 } },
        ],
      },
      { args: ["--out", "out/cut.mp4", "--strips", "strips"] },
    );

    expect(status).toBe(0);
    expect(readFileSync(join(folder, "out/cut.mp4"), "utf8")).toBe(
      String(30 * 64 * 36 * 1.5),
    );
    expect(readdirSync(join(folder, "out")).toSorted()).toEqual([
      "cut.mp4",
      "cut.wav",
    ]);
    expect(readdirSync(join(folder, "strips")).toSorted()).toEqual([
      "0000.00.png",
      "0002.00.png",
      "0003.00.png",
    ]);
    expect(calls.filter((args) => args.includes("libx264"))).toHaveLength(1);
  });

  it("should write captions from transcripts and draw the ones given", () => {
    const words = JSON.stringify({
      words: [{ text: "Hello.", start: 1.2, end: 1.8 }],
    });
    const { folder, calls } = runCut(
      { sources: { cam: { file: "cam.mp4", words: "words.json" } } },
      {
        files: { "words.json": words, "styled.ass": "" },
        args: ["--out", "cut.mp4", "--burn", "styled.ass"],
      },
    );

    expect(readFileSync(join(folder, "cut.srt"), "utf8")).toContain("Hello.");
    expect(calls.flat().some((arg) => /^subtitles=.*\.ass$/.test(arg))).toBe(
      true,
    );
  });

  it("should draw the label of a cover without being asked for captions", () => {
    const { status, calls } = runCut(
      {
        covers: [
          { source: "cam", in: 5, over: "a", start: 0, length: 1, label: "2x" },
        ],
      },
      { args: ["--out", "cut.mp4"] },
    );

    expect(status).toBe(0);
    expect(calls.flat()).toContainEqual(
      expect.stringMatching(/^subtitles=.*labels\.ass$/),
    );
  });

  it("should not replace corrected captions it was given to draw", () => {
    const words = JSON.stringify({
      words: [{ text: "Harber.", start: 1.2, end: 1.8 }],
    });
    const { folder } = runCut(
      { sources: { cam: { file: "cam.mp4", words: "words.json" } } },
      {
        files: { "words.json": words, "cut.srt": "Harbor." },
        args: ["--out", "cut.mp4", "--burn", "cut.srt"],
      },
    );

    expect(readFileSync(join(folder, "cut.srt"), "utf8")).toBe("Harbor.");
  });

  it("should play a single channel on both sides at its own loudness", () => {
    const { calls } = runCut(
      { sources: { cam: { file: "cam.mp4", sound: "mic.wav" } } },
      {
        files: {
          "mic.wav": JSON.stringify({
            format: { duration: "10.0" },
            streams: [{ codec_type: "audio", channels: 1 }],
          }),
        },
        args: ["--out", "cut.mp4"],
      },
    );

    expect(
      calls.some((args) => args.join(" ").includes("pan=stereo|c0=c0|c1=c0")),
    ).toBe(true);
  });

  it("should turn the size of an upright phone recording", () => {
    const { output, status } = runCut(
      { size: [36, 64] },
      {
        files: {
          "cam.mp4": describeRecording({
            side_data_list: [{ rotation: -90 }],
          }),
        },
      },
    );

    expect(output).toContain("nothing to repair found");
    expect(status).toBe(0);
  });

  it.each([
    [describeRecording({}, [0, 0.1, 3.1]), "holds one picture for 3.00 s"],
    [describeRecording({ color_transfer: "arib-std-b67" }), "is HDR"],
  ])(
    "should refuse a recording that must be converted first: %#",
    (camera, message) => {
      const { status, output } = runCut({}, { files: { "cam.mp4": camera } });

      expect(output).toContain(message);
      expect(status).toBe(2);
    },
  );

  it("should refuse a clip that outlasts its recording", () => {
    const { status, output } = runCut({
      clips: [{ id: "a", source: "cam", in: 8, out: 12 }],
    });

    expect(output).toContain(
      '"a" needs cam up to 12.00 s, but it lasts 10.00 s',
    );
    expect(status).toBe(2);
  });

  it("should refuse to show a voice recording that nothing covers", () => {
    const { status, output } = runCut(
      { sources: { cam: { file: "voice.wav" } } },
      { files: { "voice.wav": describeRecording(null) } },
    );

    expect(output).toContain("nothing to show at 0.00 s");
    expect(status).toBe(2);
  });

  it("should never write over a recording", () => {
    const { status, output, folder } = runCut(
      {},
      { args: ["--out", "cam.mp4"] },
    );

    expect(output).toContain("would overwrite a recording");
    expect(status).toBe(2);
    expect(readFileSync(join(folder, "cam.mp4"), "utf8")).toBe(
      describeRecording(),
    );
  });
});
