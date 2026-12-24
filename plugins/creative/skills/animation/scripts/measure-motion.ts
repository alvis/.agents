#!/usr/bin/env bun
import { readFileSync } from "node:fs";

const HELP = `usage: bun run measure-motion.ts <motion.json>

Lists what the eye reads as broken movement: limbs that change length, standing feet that slide,
and hands, heads, or hems that jump between two pictures. Exits 1 when anything is over its limit.

motion.json holds one entry per picture in every list:
  fps      pictures a second
  height   height of the character in metres, headwear included
  joints   { name: [[x, y, z], ...] } world positions in metres, Y up
  bones    [[parent, child], ...] joints whose distance must not change
  planted  { joint: [[first, last], ...] } pictures in which that foot stands still
  hands    [joint, ...]
  turns    { name: [degrees, ...] } heading of the head or body
  widths   { name: [metres, ...] } width of a hem or another soft part
  cuts     [picture, ...] first picture after each camera cut or restart; jumps into it are not counted
  limits   { limb, slip, hand, turn, width } to replace a default`;

/** largest values that still read as a solid person, as observed in reviewed character animation */
export const LIMITS = {
  /** share of the limb's own length; a rigid skeleton gives 0, so 3 % only absorbs rounding and solver error */
  limb: 0.03,
  /** share of body height; 1 cm on a 1.35 m character, the point at which a standing shoe starts to skate */
  slip: 0.0075,
  /** share of body height per picture at 24 fps; 20 cm on a 1.35 m character, beyond which a hand pops instead of moving */
  hand: 0.15,
  /** degrees per picture at 24 fps; a faster turn hides the face before the eye has followed it */
  turn: 30,
  /** share of body height per picture at 24 fps; 10 cm on a 1.35 m character, beyond which cloth snaps into another shape */
  width: 0.075,
};

/** frame rate the per-picture limits were observed at */
const LIMIT_FPS = 24;

/** world position in metres */
type Point = readonly [number, number, number];

/** sampled movement of one character */
export interface Motion {
  /** pictures a second */
  readonly fps: number;
  /** character height in metres */
  readonly height: number;
  /** world positions per joint, one per picture */
  readonly joints: Readonly<Record<string, readonly Point[]>>;
  /** joint pairs whose distance must stay constant */
  readonly bones?: ReadonlyArray<readonly [string, string]>;
  /** inclusive picture ranges in which a foot stands still */
  readonly planted?: Readonly<
    Record<string, ReadonlyArray<readonly [number, number]>>
  >;
  /** joints held to the hand limit */
  readonly hands?: readonly string[];
  /** headings in degrees, one per picture */
  readonly turns?: Readonly<Record<string, readonly number[]>>;
  /** widths in metres, one per picture */
  readonly widths?: Readonly<Record<string, readonly number[]>>;
  /** first picture after each cut */
  readonly cuts?: readonly number[];
  /** replacements for the default limits */
  readonly limits?: Partial<typeof LIMITS>;
}

/** one place where the movement breaks a limit */
export interface Finding {
  /** which limit was broken */
  readonly check: keyof typeof LIMITS;
  /** joint, bone, or part it concerns */
  readonly part: string;
  /** picture at which it is worst */
  readonly picture: number;
  /** measured value in the limit's unit: share, metres, or degrees */
  readonly value: number;
  /** value that was allowed */
  readonly limit: number;
}

/**
 * measures one character's movement against the limits.
 * @param motion sampled movement
 * @returns findings in check order, each part listed at every picture over its limit
 * @throws {Error} when a named joint or a picture range is missing from the data
 */
export function measureMotion(motion: Motion): Finding[] {
  const limits = { ...LIMITS, ...motion.limits };
  const perPicture = LIMIT_FPS / motion.fps;
  const cuts = new Set(motion.cuts);
  const joint = (name: string): readonly Point[] => {
    const track = motion.joints[name];
    if (!track?.length) throw new Error(`no positions for joint "${name}"`);
    return track;
  };
  const jumps = (
    check: Finding["check"],
    part: string,
    limit: number,
    steps: readonly number[],
  ): Finding[] =>
    steps.flatMap((value, index) =>
      value > limit && !cuts.has(index + 1)
        ? [{ check, part, picture: index + 1, value, limit }]
        : [],
    );

  return [
    ...(motion.bones ?? []).flatMap(([from, to]): Finding[] => {
      const ends = joint(to);
      const lengths = joint(from).map((point, index) =>
        distance(point, pick(ends, index, to)),
      );
      const rest = lengths.toSorted((a, b) => a - b)[lengths.length >> 1] ?? 0;
      const shares = lengths.map((length) => Math.abs(length - rest) / rest);
      const value = Math.max(...shares);
      return value > limits.limb
        ? [
            {
              check: "limb",
              part: `${from} > ${to}`,
              picture: shares.indexOf(value),
              value,
              limit: limits.limb,
            },
          ]
        : [];
    }),
    ...Object.entries(motion.planted ?? {}).flatMap(([name, ranges]) =>
      ranges.flatMap(([first, last]): Finding[] => {
        const track = joint(name);
        const start = pick(track, first, name);
        pick(track, last, name);
        const drifts = track
          .slice(first, last + 1)
          .map(([x, , z]) => Math.hypot(x - start[0], z - start[2]));
        const value = Math.max(...drifts);
        const limit = limits.slip * motion.height;
        return value > limit
          ? [
              {
                check: "slip",
                part: name,
                picture: first + drifts.indexOf(value),
                value,
                limit,
              },
            ]
          : [];
      }),
    ),
    ...(motion.hands ?? []).flatMap((name) =>
      jumps(
        "hand",
        name,
        limits.hand * motion.height * perPicture,
        steps(joint(name), distance),
      ),
    ),
    ...Object.entries(motion.turns ?? {}).flatMap(([name, headings]) =>
      jumps("turn", name, limits.turn * perPicture, steps(headings, turned)),
    ),
    ...Object.entries(motion.widths ?? {}).flatMap(([name, widths]) =>
      jumps(
        "width",
        name,
        limits.width * motion.height * perPicture,
        steps(widths, (a, b) => Math.abs(b - a)),
      ),
    ),
  ];
}

/**
 * reads one picture of a track.
 * @param track values, one per picture
 * @param index picture wanted
 * @param name track name for the error
 * @returns the value at that picture
 * @throws {Error} when the track is shorter than the picture asked for
 */
function pick<T>(track: readonly T[], index: number, name: string): T {
  const value = track[index];
  if (value === undefined) throw new Error(`"${name}" has no picture ${index}`);
  return value;
}

/**
 * compares every picture with the one before it.
 * @param track values, one per picture
 * @param change size of the change between two values
 * @returns one change per neighbouring pair
 */
function steps<T>(
  track: readonly T[],
  change: (before: T, after: T) => number,
): number[] {
  return track
    .slice(1)
    .map((after, index) => change(pick(track, index, "track"), after));
}

/**
 * measures the straight distance between two points.
 * @param a first point
 * @param b second point
 * @returns distance in metres
 */
function distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/**
 * measures how far a heading turned, the short way round.
 * @param before heading in degrees
 * @param after heading in degrees
 * @returns degrees between 0 and 180
 */
function turned(before: number, after: number): number {
  return Math.abs(((((after - before) % 360) + 540) % 360) - 180);
}

if (import.meta.main) {
  const [path, ...rest] = process.argv.slice(2);
  if (path === "--help") {
    console.log(HELP);
    process.exit(0);
  }
  if (!path || path.startsWith("-") || rest.length > 0) {
    console.error(HELP);
    process.exit(2);
  }
  const motion = JSON.parse(readFileSync(path, "utf8")) as Motion;
  const findings = measureMotion(motion);
  for (const { check, part, picture, value, limit } of findings) {
    const shown = (amount: number): string =>
      check === "limb"
        ? `${(amount * 100).toFixed(1)} %`
        : check === "turn"
          ? `${amount.toFixed(0)} degrees`
          : `${(amount * 100).toFixed(1)} cm`;
    console.log(
      `${(picture / motion.fps).toFixed(2)} s  ${check}  ${part}: ${shown(value)}, limit ${shown(limit)}`,
    );
  }
  console.log(findings.length ? `${findings.length} over the limit` : "all within the limits");
  process.exit(findings.length ? 1 : 0);
}
