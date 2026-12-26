import { describe, expect, it } from "vitest";

import { MAX_SEED, nextChoice, randomSeed } from "./wander";

/** replays a sequence of picks from a seed */
function wander(seed: number, amongs: readonly number[]): number[] {
  return amongs.reduce<{ state: number; choices: number[] }>(
    ({ state, choices }, among) => {
      const step = nextChoice(state, among);
      return { state: step.state, choices: [...choices, step.choice] };
    },
    { state: seed, choices: [] },
  ).choices;
}

describe("fn:randomSeed", () => {
  it("should draw a seed that a replay accepts", () => {
    expect(randomSeed()).toSatisfy((seed: number) => Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED);
  });
});

describe("fn:nextChoice", () => {
  it("should replay the same wandering from the same seed", () => {
    const amongs = [5, 3, 8, 2, 13, 7, 4, 9];

    const first = wander(1234, amongs);

    expect(wander(1234, amongs)).toEqual(first);
    expect(first.every((choice, index) => choice >= 0 && choice < (amongs[index] ?? 0))).toBe(true);
    expect(wander(1235, amongs)).not.toEqual(first);
  });
});
