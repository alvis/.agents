import { describe, expect, it } from "vitest";

import { MARGIN_SECONDS, findSoundFaults } from "./sound.ts";

import type { Finding, PlacedClip } from "./cut.ts";
import type { Surroundings } from "./sound.ts";

const RATE = 1000;

/**
 * draws a recording as speech and room sound.
 * @param level loudness of the speech, 1 being full scale
 * @param spoken seconds at which speech starts and ends
 * @returns amplitude at each second of the recording
 */
const recording =
  (level: number, ...spoken: Array<[number, number]>) =>
  (second: number): number =>
    spoken.some(([start, end]) => second >= start && second < end)
      ? level
      : 0.001;

/**
 * looks for faults in clips of one second each.
 * @param cuts second at which each clip starts, with the recording it comes from
 * @param gain change of loudness given to the last clip
 * @returns findings
 */
function inspect(
  cuts: Array<[number, ReturnType<typeof recording>]>,
  gain?: number,
): Finding[] {
  const clips = cuts.map(([start], index): PlacedClip => ({
    clip: {
      id: `clip${index}`,
      source: "cam",
      in: start,
      out: start + 1,
      gain: index === cuts.length - 1 ? gain : undefined,
    },
    first: index * 10,
    count: 10,
  }));
  return findSoundFaults(clips, 10, (index): Surroundings | undefined => {
    const [start, sound] = cuts[index] ?? [0, recording(0)];
    return {
      samples: Float32Array.from(
        { length: (1 + 2 * MARGIN_SECONDS) * RATE },
        (_, sample) =>
          sound(start - MARGIN_SECONDS + sample / RATE) *
          (sample % 2 === 0 ? 1 : -1),
      ),
      rate: RATE,
      margin: MARGIN_SECONDS,
    };
  });
}

describe("fn:findSoundFaults", () => {
  it("should accept edges that lie in room sound", () => {
    expect(inspect([[5, recording(0.3, [5.1, 5.9])]])).toEqual([]);
  });

  it("should name the quiet places around an edge that cuts into speech", () => {
    const findings = inspect([[5, recording(0.3, [4.8, 5.4], [5.5, 5.8])]]);

    expect(findings).toEqual([
      {
        check: "sound",
        at: 0,
        message:
          '"clip0" in 5.00 falls where sound is still going; it is quiet at 4.78 and at 5.42',
      },
    ]);
  });

  it("should stay silent where nobody speaks near an edge", () => {
    expect(inspect([[5, recording(0)]])).toEqual([]);
  });

  it("should compare the loudness of neighbors and accept a gain that evens them out", () => {
    const loud = recording(0.4, [5.1, 5.9]);
    const quiet = recording(0.2, [5.1, 5.9]);

    expect(
      inspect([
        [5, loud],
        [5, quiet],
      ]),
    ).toEqual([
      expect.objectContaining({
        check: "level",
        at: 1,
        message: expect.stringContaining('"clip1" is 6.0 dB quieter'),
      }),
    ]);
    expect(
      inspect(
        [
          [5, loud],
          [5, quiet],
        ],
        6,
      ),
    ).toEqual([]);
  });
});
