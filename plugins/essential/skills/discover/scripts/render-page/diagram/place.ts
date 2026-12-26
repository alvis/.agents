import { RenderError } from "../error.ts";
import { placeAcross } from "./across.ts";
import {
  alongMargin,
  besideLine,
  overLine,
  paintedWidth,
  reachBeside,
  settleCaptions,
} from "./caption.ts";
import {
  COLUMN_GAP,
  FRAME_PAD,
  LANE_GAP,
  LANE_INSET,
  LANE_LABEL_GAP,
  LAYER_GAP,
  margin,
  measureBox,
} from "./geometry.ts";
import { readEdges, readFlow, readNodes } from "./read.ts";

import type { AskedBoard } from "../basis.ts";
import type { Spot } from "./caption.ts";
import type {
  DiagramBlock,
  PlacedNode,
  Placement,
  ResolvedEdge,
  RoutedEdge,
} from "./shape.ts";

/**
 * measures and places every node and routes every edge.
 *
 * In a down flow `x` comes from the node's index within its layer and `y`
 * from the layer itself; an across flow is placed by `placeAcross`. There is
 * no layout engine, no force simulation, and no crossing minimisation; the
 * drawing is a pure function of the declared layers.
 * @param block the validated diagram block
 * @param path JSON path of the block, used as the prefix of every refusal
 * @param board what the board asks, which any part may name questions of
 * @returns the measured drawing, at its natural size
 */
export function place(
  block: DiagramBlock,
  path: string,
  board: AskedBoard,
): Placement {
  const nodes = readNodes(block.nodes, path, board);
  const resolved = readEdges(block.edges, nodes, path, board);
  const { flow, wrap } = readFlow(block, path);
  const layers = Math.max(...nodes.map((node) => node.layer)) + 1;
  // an across flow with no wrap is one row holding every layer
  if (flow === "across")
    return placeAcross(nodes, resolved, wrap ?? layers, path);

  const { nodeWidth, nodeHeight } = measureBox(nodes);
  const perLayer = [...Array(layers).keys()].map((layer) =>
    nodes.filter((node) => node.layer === layer),
  );
  const columns = Math.max(...perLayer.map((layer) => layer.length));
  const content = columns * nodeWidth + (columns - 1) * COLUMN_GAP;

  // an edge is long-range when it skips a layer or runs backwards; forward
  // skips take the right margin and backward runs the left, so the two
  // families never share a lane
  const sides = resolved.map((edge) =>
    edge.to.layer === edge.from.layer + 1
      ? "none"
      : edge.to.layer < edge.from.layer
        ? "left"
        : "right",
  );
  const lanes = sides.map(
    (side, index) => sides.slice(0, index).filter((seen) => seen === side).length,
  );
  const routedDown = (side: "left" | "right"): number =>
    margin(
      sides.flatMap((seen, index) =>
        seen === side
          ? [{ lane: lanes[index], width: paintedWidth(resolved[index]) }]
          : [],
      ),
    );
  // how far a box sits from the first column's left edge
  const offsetOf = (node: PlacedNode): number => {
    const layer = perLayer[node.layer];
    const row = layer.length * nodeWidth + (layer.length - 1) * COLUMN_GAP;

    return (
      Math.round((content - row) / 2) +
      layer.indexOf(node) * (nodeWidth + COLUMN_GAP)
    );
  };
  // words beside an arrow straight down an outer column may reach past the
  // boxes, further than the padding there holds
  const past = resolved
    .filter(
      (edge, index) =>
        sides[index] === "none" && offsetOf(edge.from) === offsetOf(edge.to),
    )
    .map((edge) => {
      const line = offsetOf(edge.from) + nodeWidth / 2;
      const reach = reachBeside(edge);

      return { left: reach.left - line, right: line + reach.right - content };
    });
  const left = Math.max(routedDown("left"), ...past.map((reach) => reach.left));
  const right = Math.max(routedDown("right"), ...past.map((reach) => reach.right));

  const placed = perLayer.flatMap((layer) =>
    layer.map((node) => ({
      ...node,
      x: left + offsetOf(node),
      y: FRAME_PAD + node.layer * (nodeHeight + LAYER_GAP),
    })),
  );
  const find = (id: string): PlacedNode => {
    const node = placed.find((candidate) => candidate.id === id);
    if (!node) throw new RenderError(`${path}: node ${id} was lost in layout`);
    return node;
  };

  const width = left + content + right;

  return {
    width,
    height: FRAME_PAD * 2 + layers * nodeHeight + (layers - 1) * LAYER_GAP,
    nodeWidth,
    nodeHeight,
    nodes: placed,
    edges: settleCaptions(
      resolved.map((edge, index) =>
        route({
          edge: { ...edge, from: find(edge.from.id), to: find(edge.to.id) },
          side: sides[index],
          lane: lanes[index],
          geometry: { nodeWidth, nodeHeight, left, content },
        }),
      ),
      width,
    ),
  };
}

/**
 * lists the places the words of an arrow into the next layer may take, best first
 * @param startX where it leaves its box, in px across
 * @param endX where it enters the next, in px across
 * @param middle the height halfway between the two layers, in px
 * @returns the places: beside or over its middle, then beside the stretch that
 *   leaves its own box, then beside the one that enters the next
 */
function spotsBetween(
  startX: number,
  endX: number,
  middle: number,
): [Spot, ...Spot[]] {
  // the stretches either side of the middle are half a gap long, so each
  // one's words sit a quarter of the gap from it
  const tail = middle - LAYER_GAP / 4;
  const head = middle + LAYER_GAP / 4;

  return [
    // beside a straight arrow the words sit above its middle, off the line
    // another arrow may draw across it there
    startX === endX
      ? besideLine(startX, middle, "start", -5)
      : overLine((startX + endX) / 2, middle),
    besideLine(startX, tail, "start"),
    besideLine(startX, tail, "end"),
    besideLine(endX, head, "start"),
    besideLine(endX, head, "end"),
  ];
}

/**
 * computes the polyline one edge draws, and where its words may go
 * @param params the resolved edge, its routing side and lane, and the geometry
 * @returns the routed edge with the places its words may take
 */
function route(params: {
  edge: ResolvedEdge;
  side: string;
  lane: number;
  geometry: {
    nodeWidth: number;
    nodeHeight: number;
    left: number;
    content: number;
  };
}): { edge: RoutedEdge; spots: [Spot, ...Spot[]] } {
  const { edge, side, lane, geometry } = params;
  const { nodeWidth, nodeHeight, left, content } = geometry;
  const { from, to } = edge;

  if (side === "none") {
    const startX = from.x + nodeWidth / 2;
    const endX = to.x + nodeWidth / 2;
    const startY = from.y + nodeHeight;
    const middle = startY + LAYER_GAP / 2;

    return {
      edge: {
        ...edge,
        around: false,
        points: [
          [startX, startY],
          [startX, middle],
          [endX, middle],
          [endX, to.y],
        ],
      },
      spots: spotsBetween(startX, endX, middle),
    };
  }

  const startY = from.y + nodeHeight / 2;
  const endY = to.y + nodeHeight / 2;
  const isLeft = side === "left";
  const laneX = isLeft
    ? left - LANE_INSET - lane * LANE_GAP
    : left + content + LANE_INSET + lane * LANE_GAP;
  const points = [
    [isLeft ? from.x : from.x + nodeWidth, startY],
    [laneX, startY],
    [laneX, endY],
    [isLeft ? to.x : to.x + nodeWidth, endY],
  ];

  return {
    edge: { ...edge, around: true, points },
    spots: alongMargin({
      x: isLeft ? laneX - LANE_LABEL_GAP : laneX + LANE_LABEL_GAP,
      y: (startY + endY) / 2,
      anchor: isLeft ? "end" : "start",
    }),
  };
}
