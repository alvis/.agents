import type { Finding, PlacedClip } from "./cut.ts";

/** samples of one clip and what surrounds it, one channel */
export interface Surroundings {
  /** samples from `margin` before the clip to `margin` after it, silent where the recording has none */
  readonly samples: Float32Array;
  /** samples a second */
  readonly rate: number;
  /** seconds read on each side */
  readonly margin: number;
}

/** seconds of one measurement: shorter than any speech sound, longer than one swing of a deep voice */
const WINDOW_SECONDS = 0.02;

/** seconds around an edge that are compared; a breath and the neighboring word fit in it */
export const MARGIN_SECONDS = 0.5;

/** dB between the quietest and the loudest moment near an edge below which nothing is being said there */
const SPEECH_RANGE = 12;

/** dB below its loudest moment down to which a clip's speech is counted, so that pauses do not lower its level */
const SPEECH_DEPTH = 20;

/** dB by which neighbors may differ; a larger step is plainly heard */
export const LEVEL_STEP = 3;

/**
 * checks clips by their sound, which tells the truth where word times are off.
 * @param clips laid-out clips
 * @param fps pictures a second
 * @param readSurroundings reads the sound of a clip, undefined when it has none
 * @returns edges at which sound is still going, and neighbors of different loudness
 */
export function findSoundFaults(
  clips: readonly PlacedClip[],
  fps: number,
  readSurroundings: (index: number) => Surroundings | undefined,
): Finding[] {
  const heard = clips.map((placed, index) => ({
    placed,
    sound: readSurroundings(index),
  }));
  const edges = heard.flatMap(({ placed, sound }): Finding[] => {
    if (!sound) return [];
    const { clip, first, count } = placed;
    const span = Math.round(sound.margin * sound.rate);
    const pieces = {
      in: sound.samples.subarray(0, 2 * span),
      out: sound.samples.subarray(sound.samples.length - 2 * span),
    };
    return (["in", "out"] as const).flatMap((edge) => {
      const moves = findQuiet(pieces[edge], sound.rate);
      const places = moves.map((move) => (clip[edge] + move).toFixed(2));
      return places.length === 0
        ? []
        : [
            {
              check: "sound" as const,
              at: (edge === "in" ? first : first + count) / fps,
              message: `"${clip.id}" ${edge} ${clip[edge].toFixed(2)} falls where sound is still going; it is quiet at ${places.join(" and at ")}`,
            },
          ];
    });
  });
  const levels = heard.map(({ placed, sound }) =>
    sound
      ? measureSpeechLevel(sound) + (placed.clip.gain ?? 0)
      : Number.NEGATIVE_INFINITY,
  );
  const steps = clips.slice(1).flatMap(({ clip, first }, index): Finding[] => {
    const change = (levels[index + 1] ?? 0) - (levels[index] ?? 0);
    return Number.isFinite(change) && Math.abs(change) > LEVEL_STEP
      ? [
          {
            check: "level",
            at: first / fps,
            message: `"${clip.id}" is ${Math.abs(change).toFixed(1)} dB ${change > 0 ? "louder" : "quieter"} than the clip before it; even them out with gain`,
          },
        ]
      : [];
  });
  return [...edges, ...steps];
}

/**
 * finds where an edge could move to when it stands in sound.
 * @param samples sound around the edge, which lies in the middle
 * @param rate samples a second
 * @returns seconds to the nearest quiet moment before and after it, empty when the edge is quiet already
 */
function findQuiet(samples: Float32Array, rate: number): number[] {
  const levels = measureLevels(samples, rate);
  const quietest = Math.min(...levels);
  const loudest = Math.max(...levels);
  if (loudest - quietest < SPEECH_RANGE) return [];
  const limit = (quietest + loudest) / 2;
  const middle = Math.round(levels.length / 2);
  // the join fades across one window on each side of the edge
  const quiet = levels
    .map((_, index) => index)
    .filter(
      (index) =>
        index > 0 &&
        (levels[index - 1] ?? 0) <= limit &&
        (levels[index] ?? 0) <= limit,
    );
  if (quiet.includes(middle)) return [];
  const before = quiet.findLast((index) => index < middle);
  const after = quiet.find((index) => index > middle);
  return [before, after]
    .filter((index) => index !== undefined)
    .map((index) => (index - middle) * WINDOW_SECONDS);
}

/**
 * measures how loud the speech in a clip is, pauses left out.
 * @param sound the clip with its surroundings
 * @returns level in dB
 */
function measureSpeechLevel({ samples, rate, margin }: Surroundings): number {
  const span = Math.round(margin * rate);
  const levels = measureLevels(
    samples.subarray(span, samples.length - span),
    rate,
  );
  const loudest = Math.max(...levels);
  const spoken = levels.filter((level) => level > loudest - SPEECH_DEPTH);
  const power =
    spoken.reduce((sum, level) => sum + 10 ** (level / 10), 0) / spoken.length;
  return 10 * Math.log10(power);
}

/**
 * measures the level of each window of a sound.
 * @param samples one channel
 * @param rate samples a second
 * @returns levels in dB, one per whole window
 */
function measureLevels(samples: Float32Array, rate: number): number[] {
  const size = Math.round(WINDOW_SECONDS * rate);
  return Array.from(
    { length: Math.floor(samples.length / size) },
    (_, index) => {
      const power = samples
        .subarray(index * size, (index + 1) * size)
        .reduce((sum, sample) => sum + sample * sample, 0);
      // the floor of 16-bit sound stands in for digital silence, whose level would be infinite
      return Math.max(10 * Math.log10(power / size), -96);
    },
  );
}
