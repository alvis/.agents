import { describe, expect, it } from "vitest";

import { openBoard } from "../../board-support.ts";
import { buildAssets } from "../bundle.ts";

import type { Board } from "../../board-support.ts";
import type { Block, PageData, Section } from "../types.ts";

const assets = await buildAssets();

/**
 * builds a choice between two answers
 * @param id the question's id, which is its citation code too
 * @returns the question
 */
function choice(id: string): Block {
  return {
    type: "choice", id, ref: id, label: id, ask: "Which?",
    choices: [{ value: "one" }, { value: "two" }],
  } as Block;
}

/**
 * opens a board whose map pins one question of each of two principles
 * @param overrides section fields replaced on both
 * @returns the board
 */
function openMapped(overrides: Partial<Section> = {}): Board {
  const data: PageData = {
    kind: "guided-interview",
    id: "fixture",
    action: "Interview",
    title: "Fixture",
    masthead: { eyebrow: "e", headline: "h", lede: "l" },
    map: {
      type: "diagram",
      title: "A caller asks a store",
      nodes: [
        { id: "caller", label: "Caller", layer: 0, asks: ["C1"] },
        { id: "store", label: "Store", layer: 1, asks: ["D1"] },
      ],
      edges: [{ from: "caller", to: "store", label: "asks" }],
    },
    sections: ["C1", "D1"].map((id, index) => ({
      id: `p${index + 1}`,
      label: `P${index + 1}`,
      title: `Principle ${index + 1}`,
      lede: "Why.",
      principle: { against: { question: id, options: ["two"] } },
      blocks: [choice(id)],
      ...overrides,
    })),
    reply: { heading: "Reply", template: "{{answers}}" },
  };

  return openBoard(data, assets);
}

/**
 * reads the pins one attribute is set on
 * @param board the open board
 * @param selector which pins to read
 * @returns the questions they name, each once
 */
function pinned(board: Board, selector: string): string[] {
  return [...new Set(board.all(selector).map((pin) => pin.getAttribute("data-ask-pin")!))];
}

describe("fn:installMap", () => {
  it("should let the reader leave a note on the map, as on a section", async () => {
    const board = openMapped();
    const map = board.find("[data-map]");

    map.querySelector("[data-note-add]")!.click();
    board.find("[data-note-text]").value = "The store is two stores.";
    board.find("[data-note-form]").dispatch("submit");
    await new Promise((resolve) => setImmediate(resolve));

    expect(map.querySelector("[data-note-tally]")!.textContent).toBe("1");
    expect(board.reply()).toContain("Map › A caller asks a store: The store is two stores.");
    expect(board.reply()).not.toContain("Not covered by a principle");
  });

  it("should print the map's list of parts, which starts folded away", () => {
    const board = openMapped();
    const parts = board.find("[data-map] .dg-fold");
    expect(parts.open).toBe(false);

    expect(board.print()).toContain(parts);

    expect(parts.open).toBe(false);
  });

  it("should offer no filter on a board that states no principle", () => {
    const board = openMapped({ principle: undefined });

    expect(board.all("[data-map-filter]")).toHaveLength(0);
    expect(pinned(board, '[data-ask-pin][data-status="unanswered"]')).toEqual(["C1", "D1"]);
  });

  it("should give a pin the state of the question it leads to", () => {
    const board = openMapped();
    expect(pinned(board, '[data-ask-pin][data-status="unanswered"]')).toEqual(["C1", "D1"]);

    board.find('[data-question-id="C1"] input[value="one"]').click();

    expect(pinned(board, '[data-ask-pin][data-status="answered"]')).toEqual(["C1"]);
    expect(pinned(board, '[data-ask-pin][data-status="unanswered"]')).toEqual(["D1"]);
  });

  it("should say in words and in a shape where each question stands", () => {
    const board = openMapped();
    const told = (): Set<string> =>
      new Set(
        board
          .all('[data-ask-pin="C1"]')
          .map((pin) => `${pin.querySelector("[data-pin-name]")!.textContent} ${pin.querySelector("[data-pin-shape]")!.innerHTML}`),
      );
    const [before] = told();

    board.find('[data-question-id="C1"] input[value="one"]').click();

    // the drawing and the list a phone shows in its place say the same
    expect([...told()]).toStrictEqual([
      `C1: C1. Answered: one ${board.find('[data-ask="C1"] [data-ask-glyph]').innerHTML.replace(/<\/?svg[^>]*>/g, "")}`,
    ]);
    expect(told()).not.toContain(before);
  });

  it("should dim every other principle's questions, and bring them back", () => {
    const board = openMapped();
    expect(board.find("[data-map-filter]").hidden).toBe(false);
    const [all, , second] = board.all("[data-map-section]");

    second!.click();
    expect(pinned(board, "[data-ask-pin][data-dimmed]")).toEqual(["C1"]);
    expect(second!.getAttribute("aria-pressed")).toBe("true");
    expect(all!.getAttribute("aria-pressed")).toBe("false");

    all!.click();
    expect(pinned(board, "[data-ask-pin][data-dimmed]")).toEqual([]);
  });

  it("should ignore a press between the buttons", () => {
    const board = openMapped();
    const [all] = board.all("[data-map-section]");

    board.find("[data-map-filter]").click();

    expect(all!.getAttribute("aria-pressed")).toBe("true");
    expect(pinned(board, "[data-ask-pin][data-dimmed]")).toEqual([]);
  });
});
