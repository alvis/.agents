import { describe, expect, it } from "vitest";

import { measureMotion } from "./measure-motion.ts";

import type { Motion } from "./measure-motion.ts";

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

describe("fn:measureMotion", () => {
  it("should report nothing for a rigid limb that only moves", () => {
    const result = measureMotion(
      motion({
        joints: {
          knee: [[0, 1, 0], [0.1, 1, 0], [0.2, 1, 0]],
          ankle: [[0, 0, 0], [0.1, 0, 0], [1.2, 1, 0]],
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
          knee: [[0, 1, 0], [0, 1, 0], [0, 1, 0]],
          ankle: [[0, 0, 0], [0, -0.1, 0], [0, 0, 0]],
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
      measureMotion(
        motion({ joints: { foot }, planted: { foot: [[0, 1]] } }),
      ),
    ).toEqual([]);
    expect(
      measureMotion(
        motion({ joints: { foot }, planted: { foot: [[0, 2]] } }),
      ),
    ).toEqual([
      expect.objectContaining({ check: "slip", picture: 2, value: 0.05 }),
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

  it("should allow half the change per picture at twice the frame rate", () => {
    const widths = { hem: [0.4, 0.45] };

    expect(measureMotion(motion({ widths }))).toEqual([]);
    expect(measureMotion(motion({ widths, fps: 48 }))).toEqual([
      expect.objectContaining({ check: "width", limit: 0.0375 }),
    ]);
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
