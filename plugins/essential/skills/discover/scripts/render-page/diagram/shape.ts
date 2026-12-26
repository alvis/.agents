import type { AnswerLine } from "../runtime/reply.ts";
import type { Pin } from "../types/content.ts";
import type { Rich } from "../types/inline.ts";

/**
 * how a node participates in the system.
 *
 * the role reaches the reader through three channels and never colour, which a
 * diagram keeps for where a question stands: the tag drawn inside the node,
 * the only channel that is injective, then the box's stroke pattern and its
 * stroke weight.
 */
export type NodeRole =
  | "client"
  | "edge"
  | "domain"
  | "engine"
  | "source"
  | "derived"
  | "ephemeral";

/** what an edge carries from one node to the next. */
export type EdgeKind = "flow" | "fanout" | "derive";

/** the direction a diagram's layers advance across the drawing. */
export type DiagramFlow = "down" | "across";

/** one box in the graph, placed entirely by the layer the author declares. */
export interface DiagramNode {
  /** unique handle the edges refer to */
  id: string;
  /** the name drawn inside the box, wrapped across lines as needed */
  label: string;
  /** non-negative integer band; `y` is derived from it and nothing else */
  layer: number;
  /** what the node is, drawn as a tag inside the box; defaults to `domain` */
  role?: NodeRole;
  /** one clause on what the node owns, read by the title and the text list */
  note?: string;
  /**
   * what the node holds, shown beside the graph when the node is chosen.
   *
   * a box has room for a name and a tag and nothing more, so a graph that has
   * to explain itself grows a paragraph per node that nobody reads. This puts
   * that paragraph one click away instead, in one place, for whichever node the
   * reader is actually asking about.
   */
  detail?: Rich;
  /**
   * marks the box as one of the few the design turns on.
   *
   * drawn in fill and stroke colour only, so the role's dash pattern and
   * weight, which carry the role without colour, survive it.
   */
  emphasis?: boolean;
  /**
   * the box's place in a sequence the reader follows, drawn as a numbered
   * badge on its corner; an integer from 1 to 99, used once per diagram.
   */
  step?: number;
  /**
   * the key this box shares with prose runs and code lines of the same `tie`
   * key, which all light together when any one of them is hovered or focused.
   */
  tie?: string;
  /** the `id` of each question that acts here, drawn as a link carrying its ref */
  asks?: string[];
}

/** one directed connection between two declared nodes. */
export interface DiagramEdge {
  /** `id` of the node the edge leaves */
  from: string;
  /** `id` of the node the edge enters */
  to: string;
  /** what crosses the edge, drawn beside the line */
  label?: string;
  /** the kind of traffic, drawn as pattern and arrowhead; defaults to `flow` */
  kind?: EdgeKind;
  /** the `id` of each question that acts on it, drawn as a link carrying its ref */
  asks?: string[];
}

/** a node-and-edge graph drawn as inline SVG at natural size. */
export interface DiagramBlock {
  /** discriminant of the block union */
  type: "diagram";
  /** the figure's heading */
  title: string;
  /** every box in the graph; at least one is required */
  nodes: DiagramNode[];
  /** every connection; each end must name a declared node */
  edges: DiagramEdge[];
  /** what to take from the drawing, or what it leaves out, drawn under it */
  caption?: Rich;
  /**
   * the author's numbered pins, placed against the drawing.
   *
   * a node's `detail` explains one box; a pin explains a place — a junction, a
   * boundary, a gap between two boxes that no single node owns. The two are
   * not alternatives, and a graph that only had the first would have nowhere
   * to say why the seam between two of its boxes is the interesting part.
   */
  pins?: Pin[];
  /**
   * the direction the layers advance; defaults to `down`.
   *
   * a long pipeline drawn down is a column far taller than it is wide, which
   * the reader scrolls past; `across` lays its layers left to right instead,
   * so the sequence reads like a sentence in the column it sits in.
   */
  flow?: DiagramFlow;
  /**
   * layers per row of an `across` flow, an integer of at least 2.
   *
   * rows alternate direction, so the last layer of one row and the first of
   * the next share a column and every turn drops down it rather than
   * crossing the drawing.
   */
  wrap?: number;
}

/** one question acting on a part of a diagram. */
export interface AskPin {
  /** the question's id, which its card and the runtime both know it by */
  id: string;
  /** the id of the section that asks it, which the map filters by */
  section: string;
  /** the question as it stands on a fresh page */
  line: AnswerLine;
}

/** a node once its label is wrapped and its box is placed. */
export interface PlacedNode extends DiagramNode {
  /** the resolved role, with the default applied */
  role: NodeRole;
  /** the label broken into drawn lines */
  lines: string[];
  /** left edge of the box, in px */
  x: number;
  /** top edge of the box, in px */
  y: number;
  /** the questions acting on the box, found on the board */
  pins: AskPin[];
}

/** where an edge's words sit. */
export interface Caption {
  /** where the words start, centre or end, in px */
  x: number;
  /** the words' baseline, or their middle, in px */
  y: number;
  /** which part of the words `x` places */
  anchor: "start" | "middle" | "end";
  /** set when `y` is the words' middle, beside a line round the margin, rather than their baseline */
  baseline?: "middle";
}

/** an edge once both ends resolve and its polyline is computed. */
export interface PlacedEdge {
  /** the node the edge leaves */
  from: PlacedNode;
  /** the node the edge enters */
  to: PlacedNode;
  /** the resolved kind, with the default applied */
  kind: EdgeKind;
  /** what crosses the edge, if the author said */
  label?: string;
  /** the questions acting on the edge, found on the board */
  pins: AskPin[];
  /** true when the edge skips or reverses layers and routes round the margin */
  around: boolean;
  /** the polyline the edge draws, as `x y` pairs */
  points: number[][];
  /** where the edge's label sits, absent when the edge carries none */
  caption?: Caption;
  /** the centre of the row of questions acting on the edge, in px */
  pinsAt: { x: number; y: number };
}

/** an edge once it is routed, before its words have a place. */
export type RoutedEdge = Omit<PlacedEdge, "caption" | "pinsAt">;

/** an edge once both ends resolve, before it is routed. */
export type ResolvedEdge = Omit<RoutedEdge, "around" | "points">;

/** one edge routed down a margin lane, as far as the margin's width depends on it. */
export interface LaneUse {
  /** how many lanes sit between this one and the content */
  lane: number;
  /** width of what is drawn beside the lane, in px: the edge's words or its questions */
  width: number;
}

/** the whole graph, measured and placed. */
export interface Placement {
  /** natural width of the drawing, in px */
  width: number;
  /** natural height of the drawing, in px */
  height: number;
  /** width every node box is drawn at, in px */
  nodeWidth: number;
  /** height every node box is drawn at, in px */
  nodeHeight: number;
  /** every node, in declaration order */
  nodes: PlacedNode[];
  /** every edge, in declaration order */
  edges: PlacedEdge[];
}
