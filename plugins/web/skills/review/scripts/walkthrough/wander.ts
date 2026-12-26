import { randomInt } from "node:crypto";

/** one deterministic choice and the generator state that follows it */
export interface WanderStep {
  readonly choice: number;
  readonly state: number;
}

/** the largest seed: generator state is one unsigned 32-bit word */
export const MAX_SEED = 0xff_ff_ff_ff;

// mulberry32's additive constant, the 32-bit golden-ratio increment
const INCREMENT = 0x6d_2b_79_f5;
const UINT32_RANGE = 0x1_00_00_00_00;

/**
 * draws a fresh seed for a visit that was given none, so it can be recorded
 * and replayed
 * @returns an integer in [0, MAX_SEED]
 */
export function randomSeed(): number {
  return randomInt(0, MAX_SEED + 1);
}

/**
 * advances a mulberry32 generator one step and maps the draw onto [0, among)
 * @param state current generator state, the seed before the first pick
 * @param among number of options, a positive integer
 * @returns the chosen index and the state for the next pick
 */
export function nextChoice(state: number, among: number): WanderStep {
  const next = (state + INCREMENT) >>> 0;
  let mixed = Math.imul(next ^ (next >>> 15), next | 1);
  mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
  const draw = ((mixed ^ (mixed >>> 14)) >>> 0) / UINT32_RANGE;

  return { choice: Math.floor(draw * among), state: next };
}
