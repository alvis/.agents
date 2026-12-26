import { describe, expect, it } from "vitest";

import { openBoard } from "../../board-support.ts";
import { buildAssets } from "../bundle.ts";
import { storageKey } from "./store.ts";

import type { Board } from "../../board-support.ts";
import type { StubElement } from "../../dom-support.ts";
import type { Block, PageData, TimeBars } from "../types.ts";

const assets = await buildAssets();

/** two answers on one time scale, with a value the reader can move. */
const BARS: TimeBars = {
  type: "time-bars",
  title: "How long a caller waits",
  unit: "s",
  max: 40,
  key: { solid: "waiting" },
  limit: { at: 30, label: "the gateway gives up" },
  slider: { label: "The job takes", min: 0, value: 10 },
  rows: [
    { option: "one", stretches: [{ is: "solid", to: "slider" }], note: "Waits {value} s.", past: "Cut off." },
    { option: "two", stretches: [{ is: "solid", to: 1 }], note: "Waits 1 s." },
  ],
};

/**
 * opens a board asking one choice with a time picture beside it
 * @param picture the picture
 * @returns the board
 */
function openTimed(picture: TimeBars): Board {
  const data: PageData = {
    kind: "guided-interview",
    id: "fixture",
    action: "Interview",
    title: "Fixture",
    masthead: { eyebrow: "e", headline: "h", lede: "l" },
    sections: [
      {
        id: "s", label: "S", title: "S", lede: "Why.",
        blocks: [
          { type: "choice", id: "C1", ref: "C1", label: "C", ask: "Which?", choices: [{ value: "one" }, { value: "two" }], picture } as Block,
        ],
      },
    ],
    reply: { heading: "Reply", template: "{{answers}}" },
  };

  return openBoard(data, assets);
}

/**
 * moves the slider and lets it go
 * @param board the open board
 * @param value where it stops
 */
function slide(board: Board, value: number): void {
  const input = board.find("[data-cmp-slide]").querySelector("input")!;
  input.value = String(value);
  for (const type of ["input", "change"]) input.dispatch(type);
}

describe("fn:installSliders", () => {
  it("should size the bars and write the value into every sentence that carries it", () => {
    const board = openTimed(BARS);
    expect(board.find("[data-cmp-slide]").hidden).toBe(false);

    slide(board, 25);

    expect(board.find("[data-cmp]").style["--value"]).toBe("62.5");
    expect(board.find("[data-cmp]").dataset.past).toBe("false");
    expect(board.all("[data-cmp-value]").every(({ textContent }) => textContent === "25")).toBe(true);
  });

  it.each([
    ["keep a note's mark round the whole value", "20", "25", "20"],
    ["drop a mark round part of the value rather than print a wrong one", "2", "2", "25"],
  ])("should %s", (_, marked, inMark, inValue) => {
    const board = openTimed(BARS);
    const said = board.find("[data-cmp-value]");
    said.textContent = "20";
    const mark = document.createElement("mark");
    mark.textContent = marked;
    said.append(mark as unknown as StubElement);

    slide(board, 25);

    // the stub keeps each element's text apart, so what changed is plain
    expect([mark.textContent, said.textContent]).toStrictEqual([inMark, inValue]);
  });

  it("should break the row that stops at the limit once the slider is past it", () => {
    const board = openTimed(BARS);

    slide(board, 31);

    expect(board.find("[data-cmp]").dataset.past).toBe("true");
  });

  it("should have no limit to pass where the picture names none", () => {
    const board = openTimed({ ...BARS, limit: undefined, rows: BARS.rows.map(({ past: _, ...row }) => row) });

    slide(board, 40);

    expect(board.find("[data-cmp]").style["--value"]).toBe("100");
    expect(board.find("[data-cmp]").dataset.past).toBeUndefined();
  });

  it("should never read as an answer to the question it sits in", () => {
    const board = openTimed(BARS);

    slide(board, 25);

    expect(board.find('[data-ask="C1"]').dataset.status).toBe("unanswered");
    // nothing answered, so nothing is worth keeping
    expect(board.kept[storageKey("fixture")]).toBeUndefined();
  });
});
