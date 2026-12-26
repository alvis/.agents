import { describe, expect, it } from "vitest";

import {
  findFaults,
  formatLabels,
  formatSubRip,
  layOut,
  locateRegion,
  parseCut,
  readFps,
  writeCaptions,
  writeHeard,
} from "./cut.ts";

import type { Clip, Comparison, Cover, Cut, Finding, Media } from "./cut.ts";
import type { Word } from "./words.ts";

const CAMERA: Media = { duration: 100, size: [1920, 1080], hasSound: true };

/**
 * builds a cut of one camera and one screen recording at 10 pictures a second, so that times read off directly.
 * @param clips clips of the camera unless they name another source
 * @param covers covers of the screen unless they name another source
 * @returns cut list
 */
const cutOf = (
  clips: Array<Partial<Clip> & Pick<Clip, "id" | "in" | "out">>,
  covers: Array<Partial<Cover> & Pick<Cover, "over" | "start" | "length">> = [],
): Cut => ({
  fps: 10,
  size: [1920, 1080],
  sources: { cam: { file: "cam.mp4" }, screen: { file: "screen.mp4" } },
  clips: clips.map((clip) => ({ source: "cam", ...clip })),
  covers: covers.map((cover) => ({ source: "screen", in: 0, ...cover })),
});

/**
 * looks for faults in a cut of ordinary recordings.
 * @param cut cut list
 * @param words words of the camera
 * @param isStill whether a recording looks the same at two of its seconds
 * @returns findings
 */
const inspect = (
  cut: Cut,
  words: Word[] = [],
  isStill: Parameters<typeof findFaults>[4] = () => false,
): Finding[] =>
  findFaults(
    cut,
    layOut(cut),
    { cam: CAMERA, screen: CAMERA },
    { cam: words },
    isStill,
  );

const word = (text: string, start: number, end: number): Word => ({
  text,
  start,
  end,
  isEvent: false,
});

describe("fn:parseCut", () => {
  const valid = cutOf(
    [{ id: "a", in: 0, out: 2 }],
    [{ over: "a", start: 0, length: 1 }],
  );

  it("should return a usable cut list unchanged", () => {
    expect(parseCut(valid)).toBe(valid);
  });

  it.each([
    [{ ...valid, clips: [] }, "nothing to cut"],
    [{ ...valid, size: [1920, 1081] }, "even whole pixels"],
    [{ ...valid, cilps: [] }, "unknown keys: cilps"],
    [cutOf([{ id: "a", in: 2, out: 2 }]), "ends before it starts"],
    [
      cutOf([
        { id: "a", in: 0, out: 1 },
        { id: "a", in: 2, out: 3 },
      ]),
      'two clips are called "a"',
    ],
    [cutOf([{ id: "a", in: 0, out: 1, source: "mic" }]), "sources holds cam"],
    [
      cutOf([{ id: "a", in: 0, out: 1 }], [{ over: "b", start: 0, length: 1 }]),
      "covers[0].over names no clip",
    ],
    [
      cutOf([{ id: "a", in: 0, out: 1, framing: { scale: 0.5 } }]),
      "clips[0].framing.scale is out of range",
    ],
    [
      cutOf([
        { id: "a", in: 0, out: 9, moves: [{ at: 1, over: 2 }, { at: 2 }] },
      ]),
      "clips[0].moves[1] starts before the move before it has ended",
    ],
    [
      cutOf(
        [{ id: "a", in: 0, out: 9 }],
        [{ over: "a", start: 0, length: 1, label: "{\\b1}Fast" }],
      ),
      "covers[0].label must be one line",
    ],
  ])("should refuse a broken cut list: %#", (cut, message) => {
    expect(() => parseCut(cut)).toThrow(message);
  });
});

describe("fn:readFps", () => {
  it("should read whole rates and fractions", () => {
    expect(readFps(25)).toBe(25);
    expect(readFps("30000/1001")).toBeCloseTo(29.97, 2);
  });

  it("should refuse a rounded broadcast rate and name the exact one", () => {
    expect(() => readFps(29.97)).toThrow("30000/1001");
  });
});

describe("fn:layOut", () => {
  it("should place clips end to end in whole pictures", () => {
    const { count, clips } = layOut(
      cutOf([
        { id: "a", in: 5, out: 6.04 },
        { id: "b", in: 9, out: 9.5 },
      ]),
    );

    expect(count).toBe(15);
    expect(
      clips.map(({ first, count: pictures }) => [first, pictures]),
    ).toEqual([
      [0, 10],
      [10, 5],
    ]);
  });

  it("should hide a join under a cover and pick the speaker up where the sound is", () => {
    const { shots } = layOut(
      cutOf(
        [
          { id: "a", in: 5, out: 7 },
          { id: "b", in: 20, out: 23 },
        ],
        [{ over: "b", start: -0.5, length: 1.5 }],
      ),
    );

    expect(
      shots.map(({ from, first, count, elapsed }) => ({
        from: "id" in from ? from.id : from.source,
        first,
        count,
        elapsed,
      })),
    ).toEqual([
      { from: "a", first: 0, count: 15, elapsed: 0 },
      { from: "screen", first: 15, count: 15, elapsed: 0 },
      { from: "b", first: 30, count: 20, elapsed: 1 },
    ]);
  });

  it("should close the gap of one picture that rounding leaves between edges meant to meet", () => {
    const { shots } = layOut(
      cutOf(
        [
          { id: "a", in: 0, out: 2.04 },
          { id: "b", in: 5, out: 8 },
        ],
        [
          { over: "a", start: 0.5, length: 1 },
          { over: "b", start: -0.44, length: 1.5 },
        ],
      ),
    );

    expect(
      shots.map(({ from, first, count }) => [from.source, first, count]),
    ).toEqual([
      ["cam", 0, 5],
      ["screen", 5, 11],
      ["screen", 16, 15],
      ["cam", 31, 19],
    ]);
  });

  it("should refuse covers that overlap or leave the cut", () => {
    const clips = [{ id: "a", in: 0, out: 5 }];

    expect(() =>
      layOut(
        cutOf(clips, [
          { over: "a", start: 1, length: 2 },
          { over: "a", start: 2.5, length: 1 },
        ]),
      ),
    ).toThrow("covers[0] and covers[1] overlap at 2.50 s");
    expect(() =>
      layOut(cutOf(clips, [{ over: "a", start: 4, length: 2 }])),
    ).toThrow("covers[0] runs from 4.00 to 6.00 s");
  });
});

describe("fn:findFaults", () => {
  it("should name the word a clip cuts through", () => {
    const words = [word("Most", 1, 1.4), word("teams", 1.5, 2)];

    expect(inspect(cutOf([{ id: "a", in: 0.9, out: 1.8 }]), words)).toEqual([
      expect.objectContaining({
        check: "word",
        at: 0.9,
        message: '"a" out 1.80 cuts through "teams" (1.50-2.00)',
      }),
    ]);
    expect(inspect(cutOf([{ id: "a", in: 0.9, out: 2.1 }]), words)).toEqual([]);
  });

  it("should catch a flash of the speaker between a cover and a join", () => {
    const cut = cutOf(
      [
        { id: "a", in: 0, out: 3 },
        { id: "b", in: 8, out: 11, framing: { scale: 1.2 } },
      ],
      [{ over: "a", start: 1, length: 1.8 }],
    );

    expect(inspect(cut)).toEqual([
      expect.objectContaining({ check: "flash", at: 2.8 }),
    ]);
  });

  it("should take a change of speed inside one stretch for a single shot", () => {
    const cut = cutOf(
      [{ id: "a", in: 0, out: 5 }],
      [
        { over: "a", start: 1, length: 0.3, in: 2, speed: 3 },
        { over: "a", start: 1.3, length: 1, in: 2.9 },
      ],
    );

    expect(inspect(cut)).toEqual([]);
  });

  it("should call a skip at the same size a jump, and a clear change of size a second angle", () => {
    const skip = (scale: number): Finding[] =>
      inspect(
        cutOf([
          { id: "a", in: 0, out: 3 },
          { id: "b", in: 8, out: 11, framing: { scale } },
        ]),
      );

    expect(skip(1.05)).toEqual([
      expect.objectContaining({ check: "jump", at: 3 }),
    ]);
    expect(skip(1.2)).toEqual([]);
  });

  it("should accept a wait cut out of a screen that rests, unless the framing moves", () => {
    const compared: Comparison[] = [];
    const inspectWait = (x: number): Finding[] =>
      inspect(
        cutOf(
          [{ id: "a", in: 0, out: 6 }],
          [
            { over: "a", start: 1, length: 2, in: 10, speed: 2 },
            { over: "a", start: 3, length: 2, in: 20, framing: { x } },
          ],
        ),
        [],
        (comparison) => {
          compared.push(comparison);
          return true;
        },
      );

    expect(inspectWait(0.5)).toEqual([]);
    expect(compared).toEqual([
      {
        source: "screen",
        framing: { scale: 1, x: 0.5, y: 0.5 },
        before: 13.8,
        after: 19.9,
      },
    ]);
    expect(inspectWait(0.7)).toEqual([
      expect.objectContaining({ check: "jump", at: 3 }),
    ]);
  });

  it("should judge a jump by the size a move has reached", () => {
    const cut = cutOf([
      { id: "a", in: 0, out: 3, moves: [{ at: 1, scale: 1.2 }] },
      { id: "b", in: 8, out: 11, framing: { scale: 1.2 } },
    ]);

    expect(inspect(cut).map(({ check }) => check)).toEqual(["jump"]);
  });

  it("should leave a recording that simply goes on alone", () => {
    expect(
      inspect(
        cutOf([
          { id: "a", in: 0, out: 3 },
          { id: "b", in: 3, out: 6 },
        ]),
      ),
    ).toEqual([]);
  });

  it("should warn of enlargement beyond the recording and of a clip without sound", () => {
    const cut = cutOf([
      { id: "a", in: 0, out: 3, framing: { scale: 1.6 } },
      { id: "b", in: 0, out: 3, source: "screen" },
    ]);
    const findings = findFaults(
      cut,
      layOut(cut),
      { cam: CAMERA, screen: { ...CAMERA, hasSound: false } },
      {},
      () => false,
    );

    expect(findings.map(({ check, at }) => [check, at])).toEqual([
      ["soft", 0],
      ["silent", 3],
    ]);
  });
});

describe("fn:locateRegion", () => {
  it("should fill an upright screen from a wide recording around the center given", () => {
    expect(locateRegion({ x: 0.25 }, [1920, 1080], [1080, 1920])).toEqual({
      left: 176.25,
      top: 0,
      width: 607.5,
      height: 1080,
    });
  });

  it("should stop at the edge of the recording", () => {
    expect(
      locateRegion({ scale: 2, x: 1, y: 0 }, [1920, 1080], [1920, 1080]),
    ).toEqual({ left: 960, top: 0, width: 960, height: 540 });
  });
});

describe("fn:writeHeard", () => {
  it("should mark words of which only a part is heard", () => {
    const words = [
      word("Most", 1, 1.4),
      word("teams", 1.5, 2),
      word("lose", 2.1, 2.5),
      word("time", 2.6, 3),
    ];

    expect(
      writeHeard({ id: "a", source: "cam", in: 1.2, out: 2.3 }, words),
    ).toBe("~Most~ teams ~lose~");
  });
});

describe("fn:writeCaptions", () => {
  it("should move words to the finished timeline and drop what was cut out", () => {
    const cut = cutOf([
      { id: "b", in: 20, out: 22 },
      { id: "a", in: 5, out: 7 },
    ]);
    const captions = writeCaptions(layOut(cut), {
      cam: [
        word("First.", 5.5, 6),
        word("um", 10, 10.5),
        word("Later.", 20.5, 21),
      ],
    });

    expect(captions).toEqual([
      { start: 0.5, end: 1.5, text: "Later." },
      { start: 2.5, end: 3.5, text: "First." },
    ]);
  });

  it("should hold two balanced lines at most", () => {
    const spoken =
      "we built the whole thing so that nobody on the team ever has to look for a file again and again"
        .split(" ")
        .map((text, index) => word(text, index * 0.3, index * 0.3 + 0.3));
    const captions = writeCaptions(
      layOut(cutOf([{ id: "a", in: 0, out: 7 }])),
      { cam: spoken },
    );

    expect(captions.map(({ text }) => text)).toEqual([
      "we built the whole thing so that nobody\non the team ever has to look for a file",
      "again and again",
    ]);
  });

  it("should break a line after a comma and never after a word that leans on the next", () => {
    const spoken =
      "it searches every drive, every chat, and every email at once."
        .split(" ")
        .map((text, index) => word(text, index * 0.3, index * 0.3 + 0.3));

    expect(
      writeCaptions(layOut(cutOf([{ id: "a", in: 0, out: 4 }])), {
        cam: spoken,
      })[0]?.text,
    ).toBe("it searches every drive,\nevery chat, and every email at once.");
  });

  it("should keep short sentences together unless few words are asked for", () => {
    const timeline = layOut(cutOf([{ id: "a", in: 0, out: 4 }]));
    const words = {
      cam: [word("No", 0, 0.4), word("tags.", 0.4, 1), word("None.", 1.2, 2)],
    };

    expect(writeCaptions(timeline, words).map(({ text }) => text)).toEqual([
      "No tags. None.",
    ]);
    expect(writeCaptions(timeline, words, 2).map(({ text }) => text)).toEqual([
      "No tags.",
      "None.",
    ]);
  });

  it.each([
    [
      "Most teams lose two hours a day just looking for the right file.",
      [
        "Most teams lose",
        "two hours",
        "a day just looking",
        "for the right file.",
      ],
    ],
    ["Just open Harbor, then ask.", ["Just open Harbor,", "then ask."]],
  ])(
    "should divide a sentence at its pauses, keeping numbers and small words with what follows: %s",
    (sentence, groups) => {
      const spoken = sentence
        .split(" ")
        .map((text, index) => word(text, index * 0.3, index * 0.3 + 0.3));

      expect(
        writeCaptions(
          layOut(cutOf([{ id: "a", in: 0, out: 4 }])),
          { cam: spoken },
          4,
        ).map(({ text }) => text),
      ).toEqual(groups);
    },
  );

  it("should leave a gap before the next caption", () => {
    const captions = writeCaptions(
      layOut(cutOf([{ id: "a", in: 0, out: 3 }])),
      { cam: [word("One.", 0, 1), word("Two.", 1.1, 2)] },
      1,
    );

    expect(captions[0]?.end).toBeCloseTo(0.9);
    expect(captions[1]?.start).toBeCloseTo(1.1);
  });
});

describe("fn:formatLabels", () => {
  const clips = [{ id: "a", in: 0, out: 6 }];

  it("should show one label for as long as covers that meet carry it", () => {
    const label = "Wait shortened";
    const file = formatLabels(
      layOut(
        cutOf(clips, [
          { over: "a", start: 1, length: 1, label },
          { over: "a", start: 2, length: 1.5, label },
          { over: "a", start: 4, length: 1 },
        ]),
      ),
      [1920, 1080],
    );

    expect(
      file?.split("\n").filter((line) => line.startsWith("Dialogue")),
    ).toEqual(["Dialogue: 0:00:01.00,0:00:03.50,Label,Wait shortened"]);
  });

  it("should write nothing without a label", () => {
    expect(
      formatLabels(
        layOut(cutOf(clips, [{ over: "a", start: 1, length: 1 }])),
        [1920, 1080],
      ),
    ).toBeUndefined();
  });
});

describe("fn:formatSubRip", () => {
  it("should write numbered entries with clock times", () => {
    expect(formatSubRip([{ start: 3661.5, end: 3662.25, text: "Hi." }])).toBe(
      "1\n01:01:01,500 --> 01:01:02,250\nHi.\n",
    );
  });
});
