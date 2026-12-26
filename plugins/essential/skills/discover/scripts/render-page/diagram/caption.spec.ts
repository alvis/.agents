import { describe, expect, it } from "vitest";

import { emptyContext } from "../context.ts";
import { PIN_HEIGHT, pinsWidth } from "./ask-pin.ts";
import { CAPTION_PAD, FRAME_PAD, captionWidth } from "./geometry.ts";
import { place } from "./place.ts";

import type { AskedBoard } from "../basis.ts";
import type { DiagramBlock, DiagramEdge, DiagramFlow, Placement } from "./shape.ts";

/** a caption's drawn height, in px: the .8125rem face at a 16px root, rounded up. */
const CAPTION_HEIGHT = 13;

/** an area of the drawing, as its left, top, right and bottom edges in px. */
type Area = [number, number, number, number];

/** a board asking two questions, for arrows to name. */
const board: AskedBoard = {
  ...emptyContext().asked,
  questions: new Map(
    ["way", "size"].map((id) => [
      id,
      {
        block: { type: "note", id, ref: id.toUpperCase(), label: id, ask: "Which?" },
        path: "sections[0].blocks[0]",
        section: { id: "s", label: "S", title: "S", blocks: [] },
      },
    ]),
  ),
};

/**
 * places boxes in layers, joined by the given arrows
 * @param flow the way the layers advance
 * @param layers the boxes of each layer, by a letter each
 * @param edges the arrows, `ac` standing for one from `a` to `c` with words of its own
 * @returns the drawing
 */
function draw(
  flow: DiagramFlow,
  layers: string[],
  edges: (string | DiagramEdge)[],
): Placement {
  const block: DiagramBlock = {
    type: "diagram",
    title: "Ways in",
    flow,
    nodes: layers.flatMap((ids, layer) =>
      [...ids].map((id) => ({ id, label: `Box ${id}`, layer })),
    ),
    edges: edges.map((edge) =>
      typeof edge === "string"
        ? { from: edge[0]!, to: edge[1]!, label: `sends ${edge} along` }
        : edge,
    ),
  };

  return place(block, "map", board);
}

/**
 * lists the rows of questions beside the arrows
 * @param placement the drawing
 * @returns one area per arrow that names any
 */
function pinRows({ edges }: Placement): Area[] {
  return edges
    .filter(({ pins }) => pins.length)
    .map(({ pins, pinsAt: { x, y } }) => {
      const half = pinsWidth(pins.length) / 2;

      return [x - half, y - PIN_HEIGHT / 2, x + half, y + PIN_HEIGHT / 2];
    });
}

/**
 * lists the words beside the arrows
 * @param placement the drawing
 * @returns one area per arrow that carries any
 */
function words({ edges }: Placement): Area[] {
  return edges.flatMap(({ caption, label }): Area[] => {
    if (!caption) return [];
    const { x, y, anchor, baseline } = caption;
    const width = captionWidth(label);
    const left = { start: x, middle: x - width / 2, end: x - width }[anchor];
    const bottom = baseline === "middle" ? y + CAPTION_HEIGHT / 2 : y;

    return [[left, bottom - CAPTION_HEIGHT, left + width, bottom]];
  });
}

/**
 * lists the boxes
 * @param placement the drawing
 * @returns one area per box
 */
function boxes({ nodes, nodeWidth, nodeHeight }: Placement): Area[] {
  return nodes.map(({ x, y }) => [x, y, x + nodeWidth, y + nodeHeight]);
}

/**
 * counts what is painted over something else, or past the drawing's sides
 * @param placement the drawing
 * @returns how many pairs clash and how many areas are cut off
 */
function faults(placement: Placement): { clashes: number; cut: number } {
  const beside = [...words(placement), ...pinRows(placement)];
  const all = [...beside, ...boxes(placement)];

  return {
    clashes: beside.flatMap((a, index) =>
      all
        .slice(index + 1)
        .filter((b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]),
    ).length,
    cut: beside.filter(
      ([left, top, right, bottom]) =>
        left < 0 || top < 0 || right > placement.width || bottom > placement.height,
    ).length,
  };
}

/**
 * names a question on arrows that carry words
 * @param edges the arrows, as two letters each
 * @returns the arrows, every one naming the first question
 */
function asking(edges: string[]): DiagramEdge[] {
  return edges.map((edge) => ({
    from: edge[0]!,
    to: edge[1]!,
    label: `sends ${edge} along`,
    asks: ["way"],
  }));
}

/**
 * draws several arrows between the last box of one row and the first of the next
 * @param count how many arrows
 * @param more what each carries besides its words
 * @returns the drawing
 */
function turn(count: number, more: Partial<DiagramEdge> = {}): Placement {
  const block: DiagramBlock = {
    type: "diagram",
    title: "Turn",
    flow: "across",
    wrap: 2,
    nodes: ["a", "b", "c"].map((id, layer) => ({ id, label: id, layer })),
    edges: [...Array(count).keys()].map((index) => ({ from: "b", to: "c", label: `way ${index}`, ...more })),
  };

  return place(block, "map", board);
}

/** a drawing with nothing wrong in it. */
const CLEAR = { clashes: 0, cut: 0 };

describe("fn:settleCaptions", () => {
  const pairs = ["ab", "cd"];

  it.each([
    ["into one box", ["ac", "bc"]],
    ["out of one box", ["ac", "ad"]],
    ["crossing", ["ad", "bc"]],
    ["every way at once", ["ac", "ad", "bc", "bd"]],
  ])("should give each arrow's words a place of their own for arrows %s", (_, edges) => {
    expect(faults(draw("down", pairs, edges))).toStrictEqual(CLEAR);
    expect(faults(draw("across", pairs, edges))).toStrictEqual(CLEAR);
  });

  it.each([
    ["into one box", ["ac", "bc"]],
    ["every way at once", ["ac", "ad", "bc", "bd"]],
  ])("should keep their questions apart too for arrows %s", (_, edges) => {
    expect(faults(draw("across", pairs, asking(edges)))).toStrictEqual(CLEAR);
  });

  it("should keep two arrows that skip a layer apart, questions included", () => {
    expect(faults(draw("down", ["ab", "x", "c"], asking(["ac", "bc"])))).toStrictEqual(CLEAR);
  });

  it("should cover no box with the question on an arrow that passes it", () => {
    expect(faults(draw("down", ["a", "b", "c"], ["ab", "bc", ...asking(["ac"])]))).toStrictEqual(CLEAR);
  });

  it("should make room for questions wider than the words beside them", () => {
    const skips = { from: "a", to: "c", asks: ["way", "size"] };

    expect(faults(draw("down", ["a", "b", "c"], [skips]))).toStrictEqual(CLEAR);
  });

  it("should make room for long words beside an arrow straight down", () => {
    const long = { from: "a", to: "b", label: "approved by the reviewer" };

    expect(faults(draw("down", ["a", "b"], [long]))).toStrictEqual(CLEAR);
  });

  it("should make room for a question on the other side of an arrow's words", () => {
    expect(faults(draw("down", ["a", "b"], asking(["ab"])))).toStrictEqual(CLEAR);
  });

  it.each([
    ["words", 6, {}],
    ["words and questions", 2, { asks: ["way"] }],
  ])("should keep the %s of arrows down one turn apart", (_, count, more) => {
    expect(faults(turn(count, more))).toStrictEqual(CLEAR);
  });

  it("should still print an arrow's words where every place is taken", () => {
    const placed = turn(7).edges;

    expect(placed[6]!.caption).toStrictEqual(placed[0]!.caption);
  });

  it("should refuse an arrow naming a question the board never asks", () => {
    expect(() => draw("down", ["a", "b"], [{ from: "a", to: "b", asks: ["gone"] }])).toThrow(
      'map.edges[0].asks[0]: no question on this board has id "gone"',
    );
  });

  it("should keep the words of two arrows turning into one row apart", () => {
    const block: DiagramBlock = {
      type: "diagram",
      title: "Turn",
      flow: "across",
      wrap: 2,
      nodes: [
        { id: "a", label: "A", layer: 0 },
        ...["p", "q", "r"].map((id) => ({ id, label: id, layer: 1 })),
        ...["s", "t"].map((id) => ({ id, label: id, layer: 2 })),
      ],
      edges: [
        { from: "p", to: "t", label: "one" },
        { from: "q", to: "s", label: "two" },
      ],
    };

    expect(faults(place(block, "map", board))).toStrictEqual(CLEAR);
  });

  it("should keep a question off the point where another arrow branches away", () => {
    const placement = draw("across", ["ab", "cd"], [...asking(["ac"]), { from: "a", to: "d" }]);
    const fork = placement.edges[1]!.points[1]!;
    const [[left, , right]] = pinRows(placement) as [Area];

    expect(left < fork[0]! && fork[0]! < right).toBe(false);
  });

  it("should leave an arrow alone on its line with its words at the middle", () => {
    const [edge] = draw("across", pairs, ["ac"]).edges;
    const [start, end] = [edge!.points[0]!, edge!.points.at(-1)!];

    expect(edge!.caption?.x).toBe((start[0]! + end[0]!) / 2);
  });
});

describe("the gap an across flow leaves for words", () => {
  const label = "one press, or a retry";
  const need = captionWidth(label) + 2 * CAPTION_PAD;
  const gapOf = ({ width, nodeWidth }: Placement): number =>
    width - 2 * FRAME_PAD - 2 * nodeWidth;

  it("should hold them once where the other arrow turns away below them", () => {
    expect(gapOf(draw("across", ["ab", "cd"], [{ from: "a", to: "c", label }, { from: "a", to: "d" }]))).toBe(need);
  });

  it("should hold them twice where another arrow comes down across them", () => {
    expect(gapOf(draw("across", ["ab", "cd"], [{ from: "b", to: "d", label }, { from: "a", to: "d" }]))).toBe(2 * need);
  });
});
