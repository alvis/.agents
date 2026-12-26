import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { LIMITS, measureMotion, parseMotion } from "./measure-motion.ts";

import type { Finding, Motion } from "./measure-motion.ts";

/**
 * builds a 1 m tall character at 24 fps, so limits read directly as shares of a metre.
 * @param overrides fields the case is about
 * @returns complete motion data
 */
const motion = (overrides: Partial<Motion>): Motion => ({
  fps: 24,
  height: 1,
  joints: {},
  ...overrides,
});

/**
 * builds two pictures between which one thing changes by a known amount.
 * @param check limit the change is meant for
 * @param amount size of the change in that limit's unit, on a 1 m character
 * @returns the fields that show it
 */
function changed(check: Finding["check"], amount: number): Partial<Motion> {
  const still: Motion["joints"][string] = [
    [0, 1, 0],
    [0, 1, 0],
    [0, 1, 0],
  ];
  const moved: Motion["joints"][string] = [
    [0, 0, 0],
    [amount, 0, 0],
    [amount, 0, 0],
  ];
  const stretched: Motion["joints"][string] = [
    [0, 0, 0],
    [0, -amount, 0],
    [0, 0, 0],
  ];
  const cases: Record<Finding["check"], Partial<Motion>> = {
    limb: {
      joints: { knee: still, ankle: stretched },
      bones: [["knee", "ankle"]],
    },
    slip: { joints: { foot: moved }, planted: { foot: [[0, 1]] } },
    hand: { joints: { hand: moved }, hands: ["hand"] },
    turn: { turns: { head: [0, amount, amount] } },
    width: { widths: { hem: [0.5, 0.5 + amount, 0.5 + amount] } },
  };
  return cases[check];
}

describe("fn:measureMotion", () => {
  it("should report nothing for a rigid limb that only moves", () => {
    const result = measureMotion(
      motion({
        joints: {
          knee: [
            [0, 1, 0],
            [0.1, 1, 0],
            [0.2, 1, 0],
          ],
          ankle: [
            [0, 0, 0],
            [0.1, 0, 0],
            [1.2, 1, 0],
          ],
        },
        bones: [["knee", "ankle"]],
      }),
    );

    expect(result).toEqual([]);
  });

  it("should report a limb at the picture where it is stretched most", () => {
    const result = measureMotion(
      motion({
        joints: {
          knee: [
            [0, 1, 0],
            [0, 1, 0],
            [0, 1, 0],
          ],
          ankle: [
            [0, 0, 0],
            [0, -0.1, 0],
            [0, 0, 0],
          ],
        },
        bones: [["knee", "ankle"]],
      }),
    );

    expect(result).toEqual([
      expect.objectContaining({
        check: "limb",
        part: "knee > ankle",
        picture: 1,
        value: expect.closeTo(0.1),
      }),
    ]);
  });

  it("should count slip only while the foot stands and ignore its height", () => {
    const foot: Motion["joints"][string] = [
      [0, 0, 0],
      [0, 0.02, 0],
      [0.05, 0, 0],
      [0.5, 0, 0],
    ];

    expect(
      measureMotion(motion({ joints: { foot }, planted: { foot: [[0, 1]] } })),
    ).toEqual([]);
    expect(
      measureMotion(motion({ joints: { foot }, planted: { foot: [[0, 2]] } })),
    ).toEqual([
      expect.objectContaining({ check: "slip", picture: 2, value: 0.05 }),
    ]);
  });

  it("should count slip towards the camera as well as sideways", () => {
    const foot: Motion["joints"][string] = [
      [0, 0, 0],
      [0, 0, 0.05],
    ];

    const result = measureMotion(
      motion({ joints: { foot }, planted: { foot: [[0, 1]] } }),
    );

    expect(result).toEqual([
      expect.objectContaining({ check: "slip", value: 0.05 }),
    ]);
  });

  it("should list every hand jump except the one into a cut", () => {
    const hand: Motion["joints"][string] = [
      [0, 0, 0],
      [0.3, 0, 0],
      [0.6, 0, 0],
    ];

    const result = measureMotion(
      motion({ joints: { hand }, hands: ["hand"], cuts: [2] }),
    );

    expect(result).toEqual([
      expect.objectContaining({ check: "hand", picture: 1 }),
    ]);
  });

  it("should measure a turn the short way round", () => {
    const result = measureMotion(
      motion({ turns: { head: [350, 10, 60, -170] } }),
    );

    expect(result.map(({ picture, value }) => [picture, value])).toEqual([
      [2, 50],
      [3, 130],
    ]);
  });

  // each default limit, just inside and just outside, on a 1 m character at 24 and at 48 pictures a second
  it.each([
    ["limb", 24, 0.029, 0.031],
    ["slip", 24, 0.007, 0.008],
    ["hand", 24, 0.149, 0.151],
    ["turn", 24, 29.9, 30.1],
    ["width", 24, 0.074, 0.076],
    ["limb", 48, 0.029, 0.031],
    ["slip", 48, 0.007, 0.008],
    ["hand", 48, 0.074, 0.076],
    ["turn", 48, 14.9, 15.1],
    ["width", 48, 0.037, 0.038],
  ] as const)(
    "should hold %s at %i pictures a second between %d and %d",
    (check, fps, inside, outside) => {
      const allowed = measureMotion(motion({ ...changed(check, inside), fps }));
      const refused = measureMotion(
        motion({ ...changed(check, outside), fps }),
      );

      expect(allowed).toEqual([]);
      expect(refused).toEqual([expect.objectContaining({ check, picture: 1 })]);
    },
  );

  it.each(["slip", "hand", "width"] as const)(
    "should allow a character half as tall half the %s",
    (check) => {
      const share = LIMITS[check];

      const allowed = measureMotion(
        motion({ ...changed(check, share * 0.49), height: 0.5 }),
      );
      const refused = measureMotion(
        motion({ ...changed(check, share * 0.51), height: 0.5 }),
      );

      expect(allowed).toEqual([]);
      expect(refused).toHaveLength(1);
    },
  );

  it.each(["limb", "slip", "hand", "turn", "width"] as const)(
    "should let the data replace the %s limit",
    (check) => {
      const data = changed(check, LIMITS[check] * 1.1);

      const result = measureMotion(
        motion({ ...data, limits: { [check]: LIMITS[check] * 1.2 } }),
      );

      expect(result).toEqual([]);
    },
  );

  it("should reject a bone without length", () => {
    const point: Motion["joints"][string] = [
      [0, 0, 0],
      [0, 0, 0],
    ];

    expect(() =>
      measureMotion(
        motion({ joints: { a: point, b: point }, bones: [["a", "b"]] }),
      ),
    ).toThrow("the bone has no length");
  });

  it("should reject a joint without positions", () => {
    expect(() => measureMotion(motion({ hands: ["hand"] }))).toThrow(
      'no positions for joint "hand"',
    );
  });

  it("should reject a standing range past the last picture", () => {
    expect(() =>
      measureMotion(
        motion({
          joints: { foot: [[0, 0, 0]] },
          planted: { foot: [[0, 3]] },
        }),
      ),
    ).toThrow('"foot" has no picture 3');
  });
});

/** complete data in which nothing is over a limit */
const CLEAN = {
  fps: 24,
  height: 1,
  joints: {
    knee: [
      [0, 1, 0],
      [0, 1, 0],
    ],
    ankle: [
      [0, 0, 0],
      [0, 0, 0],
    ],
  },
  bones: [["knee", "ankle"]],
  planted: { ankle: [[0, 1]] },
  hands: ["knee"],
  turns: { head: [0, 5] },
  widths: { hem: [0.5, 0.5] },
  cuts: [1],
  limits: { hand: 0.2 },
};

describe("fn:parseMotion", () => {
  it("should return complete data unchanged", () => {
    expect(parseMotion(CLEAN)).toEqual(CLEAN);
  });

  it.each([
    ["an empty object", {}, "fps must be a finite number"],
    ["a list", [], "motion.json must be an object"],
    ["no height", { ...CLEAN, height: undefined }, "height must be a finite"],
    ["a height of 0", { ...CLEAN, height: 0 }, "height must be above 0"],
    [
      "a position the solver failed on",
      {
        ...CLEAN,
        joints: {
          ...CLEAN.joints,
          ankle: [
            [0, 0, 0],
            [0, null, 0],
          ],
        },
      },
      "joints.ankle[1] must be a finite number",
    ],
    [
      "a position without depth",
      {
        ...CLEAN,
        joints: {
          ...CLEAN.joints,
          ankle: [
            [0, 0, 0],
            [0, 0],
          ],
        },
      },
      "joints.ankle[1] must be [x, y, z]",
    ],
    [
      "a heading of NaN",
      { ...CLEAN, turns: { head: [0, NaN] } },
      "turns.head[1]",
    ],
    [
      "a list shorter than the others",
      { ...CLEAN, widths: { hem: [0.5] } },
      "widths.hem has 1 pictures, but joints.knee has 2",
    ],
    ["a misspelled key", { ...CLEAN, plantd: {} }, "unknown keys: plantd"],
    [
      "a misspelled limit",
      { ...CLEAN, limits: { hands: 1 } },
      "unknown keys: hands",
    ],
    ["an unknown hand", { ...CLEAN, hands: ["paw"] }, "hands names a joint"],
    ["an unknown bone end", { ...CLEAN, bones: [["knee", "toe"]] }, "bones[0]"],
    ["half a bone", { ...CLEAN, bones: [["knee"]] }, "bones[0] must hold two"],
    [
      "an unknown foot",
      { ...CLEAN, planted: { toe: [[0, 1]] } },
      "planted names",
    ],
    [
      "a standing range past the end",
      { ...CLEAN, planted: { ankle: [[0, 2]] } },
      "planted.ankle must be a picture from 0 to 1",
    ],
    [
      "a standing range that runs backwards",
      { ...CLEAN, planted: { ankle: [[1, 0]] } },
      "ends before it starts",
    ],
    [
      "a cut between pictures",
      { ...CLEAN, cuts: [0.5] },
      "cuts must be a picture",
    ],
    [
      "a single picture",
      { fps: 24, height: 1, turns: { head: [0] } },
      "at least 2 pictures",
    ],
    [
      "nothing to measure",
      { fps: 24, height: 1, joints: CLEAN.joints, planted: { ankle: [] } },
      "nothing to measure",
    ],
  ])("should refuse %s", (_, data, message) => {
    expect(() => parseMotion(data)).toThrow(message);
  });
});

describe("cmd:measure-motion", () => {
  /**
   * runs the command on one file.
   * @param text content of motion.json
   * @returns exit code and printed text
   */
  const run = (text: string): { status: number | null; output: string } => {
    const folder = mkdtempSync(join(tmpdir(), "measure-motion-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, "motion.json");
    writeFileSync(path, text);
    const { status, stdout, stderr } = spawnSync(
      "bun",
      ["run", join(import.meta.dirname, "measure-motion.ts"), path],
      { encoding: "utf8" },
    );
    return { status, output: stdout + stderr };
  };

  it("should exit 0 on clean movement", () => {
    const result = run(JSON.stringify(CLEAN));

    expect(result).toEqual({ status: 0, output: "all within the limits\n" });
  });

  it("should exit 1 and name the second of a fault", () => {
    const result = run(
      JSON.stringify({ ...CLEAN, turns: { head: [0, 90] }, cuts: [] }),
    );

    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "0.04 s  turn  head: 90 degrees, limit 30 degrees",
    );
  });

  it.each([
    ["incomplete data", "{}"],
    ["broken JSON", "{"],
  ])("should exit 2 on %s", (_, text) => {
    const result = run(text);

    expect(result.status).toBe(2);
    expect(result.output).toContain("cannot measure");
  });
});
