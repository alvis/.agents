import { PIN_HEIGHT, pinsWidth } from "./ask-pin.ts";
import { CAPTION_RISE, captionWidth } from "./geometry.ts";

import type { Caption, PlacedEdge, ResolvedEdge, RoutedEdge } from "./shape.ts";

/** clear space between a pin and the line it hangs from, in px. */
const PIN_CLEAR = 4;
/** height a caption's letters reach above its baseline, in px: the .8125rem face with its halo. */
const ASCENT = 12;
/** depth a caption's letters reach below its baseline, in px. */
const DESCENT = 3;

/** clear space between a vertical line and the words beside it, in px. */
const SIDE_GAP = 9;

/** a caption's drawn height, in px, which is also what moving it one line takes. */
const CAPTION_LINE = ASCENT + DESCENT;

/** a point of the drawing, in px. */
interface Point {
  /** how far across */
  x: number;
  /** how far down */
  y: number;
}

/** one place an arrow's words and the questions acting on it may take. */
export interface Spot {
  /** where the words go */
  caption: Caption;
  /**
   * finds the centre of the row of questions
   * @param width the row's width, in px
   * @param worded whether the arrow carries words for the row to stay clear of
   * @returns the centre
   */
  pins: (width: number, worded: boolean) => Point;
}

/** an area something is painted over, in px. */
interface Area {
  /** left edge */
  left: number;
  /** top edge */
  top: number;
  /** right edge */
  right: number;
  /** bottom edge */
  bottom: number;
}

/**
 * places words over a horizontal stretch, with the questions hanging below it
 * @param x the stretch's middle, in px across
 * @param y the stretch's height, in px down
 * @param row how many rows of words and of questions are already there
 * @returns the place
 */
export function overLine(x: number, y: number, row = 0): Spot {
  return {
    caption: { x, y: y - CAPTION_RISE - row * CAPTION_LINE, anchor: "middle" },
    pins: (_, worded) => ({
      x,
      y: y + (worded ? PIN_HEIGHT / 2 + PIN_CLEAR : 0) + row * (PIN_HEIGHT + PIN_CLEAR),
    }),
  };
}

/**
 * places words on one side of a vertical stretch, with the questions on the other
 * @param x the stretch, in px across
 * @param y the stretch's middle, in px down
 * @param anchor the end of the words nearer the stretch
 * @param baseline how far below the middle the words' baseline sits, in px; 5 centres them on it
 * @returns the place
 */
export function besideLine(
  x: number,
  y: number,
  anchor: "start" | "end",
  baseline = 5,
): Spot {
  const away = anchor === "start" ? 1 : -1;

  return {
    caption: { x: x + away * SIDE_GAP, y: y + baseline, anchor },
    pins: (width, worded) => ({
      x: worded ? x - away * (width / 2 + PIN_CLEAR) : x,
      y,
    }),
  };
}

/**
 * places words where only empty space lies on their side of the line, with the
 * questions under them, so neither covers a box on the line's other side
 * @param caption where the words go, by their middle
 * @returns the place
 */
export function clearOfBoxes(caption: Omit<Caption, "baseline">): Spot {
  const { x, y, anchor } = caption;

  return {
    caption: { ...caption, baseline: "middle" },
    pins: (width, worded) => ({
      x: anchor === "end" ? x - width / 2 : x + width / 2,
      y: worded ? y + (CAPTION_LINE + PIN_HEIGHT) / 2 : y,
    }),
  };
}

/**
 * lists places along a line round the margin, where several may turn about one middle
 * @param caption where the words go by choice, by their middle
 * @returns the places: that one, then ever further along the line either way
 */
export function alongMargin(caption: Omit<Caption, "baseline">): [Spot, ...Spot[]] {
  const moved = (lines: number): Spot =>
    clearOfBoxes({ ...caption, y: caption.y + lines * CAPTION_LINE });

  return [moved(0), moved(1), moved(-1), moved(2), moved(-2), moved(3), moved(-3)];
}

/**
 * lists places beside an arrow that drops straight from one row to the next.
 *
 * another arrow between the same two boxes runs down the same line, so its
 * words take a line of their own above or below the first's, then the line's
 * other side. Two lines either way is what the strip between the rows holds.
 * @param line the arrow, in px across
 * @param y the strip's middle, in px down
 * @param inward 1 where the drawing lies to the right of the arrow, -1 to its left
 * @param gap clear space between the arrow and the words, in px
 * @returns the places, the inward side's first
 */
export function besideTurn(
  line: number,
  y: number,
  inward: 1 | -1,
  gap: number,
): [Spot, ...Spot[]] {
  const at = (side: 1 | -1, lines: number): Spot =>
    clearOfBoxes({
      x: line + side * gap,
      y: y + lines * CAPTION_LINE,
      anchor: side < 0 ? "end" : "start",
    });
  const outward = inward < 0 ? 1 : -1;

  return [
    at(inward, 0),
    at(inward, -1),
    at(inward, 1),
    at(inward, -2),
    at(inward, 2),
    at(outward, 0),
  ];
}

/**
 * measures how tall a drawing must be to hold the questions on its arrows
 * @param edges the arrows, placed
 * @returns the height, in px, zero where no arrow names a question
 */
export function heightOfPins(edges: PlacedEdge[]): number {
  return Math.max(
    0,
    ...edges
      .filter(({ pins }) => pins.length)
      .map(({ pinsAt }) => pinsAt.y + PIN_HEIGHT / 2 + PIN_CLEAR),
  );
}

/**
 * measures the widest thing an arrow paints beside its line
 * @param edge the arrow
 * @returns the width of its words or of its questions, in px
 */
export function paintedWidth(edge: ResolvedEdge): number {
  return Math.max(captionWidth(edge.label), pinsWidth(edge.pins.length));
}

/**
 * measures how far an arrow straight down reaches either side of its line
 * @param edge the arrow
 * @returns the room its natural place takes on each side, in px
 */
export function reachBeside(edge: ResolvedEdge): { left: number; right: number } {
  const row = pinsWidth(edge.pins.length);
  if (edge.label === undefined) return { left: row / 2, right: row / 2 };

  return {
    left: row ? row + PIN_CLEAR : 0,
    right: SIDE_GAP + captionWidth(edge.label),
  };
}

/**
 * finds where an arrow's questions go in one place
 * @param edge the arrow
 * @param spot the place
 * @returns the centre of their row, in px
 */
function pinsIn(edge: RoutedEdge, spot: Spot): Point {
  return spot.pins(pinsWidth(edge.pins.length), edge.label !== undefined);
}

/**
 * measures everything an arrow would paint beside its line
 * @param edge the arrow
 * @param spot the place tried
 * @returns the words' area and the pins', whichever of them it carries
 */
function areasOf(edge: RoutedEdge, spot: Spot): Area[] {
  const areas: Area[] = [];
  if (edge.label !== undefined) {
    const { x, y, anchor, baseline } = spot.caption;
    const width = captionWidth(edge.label);
    const left = { start: x, middle: x - width / 2, end: x - width }[anchor];
    const top = y - (baseline === "middle" ? CAPTION_LINE / 2 : ASCENT);
    areas.push({ left, top, right: left + width, bottom: top + CAPTION_LINE });
  }
  if (edge.pins.length) {
    const { x, y } = pinsIn(edge, spot);
    const half = pinsWidth(edge.pins.length) / 2;
    areas.push({
      left: x - half,
      top: y - PIN_HEIGHT / 2,
      right: x + half,
      bottom: y + PIN_HEIGHT / 2,
    });
  }

  return areas;
}

/**
 * says whether two areas share any of the drawing
 * @param a one area
 * @param b the other
 * @returns true where one would be painted over the other
 */
function overlap(a: Area, b: Area): boolean {
  return (
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  );
}

/**
 * gives every arrow's words and questions a place of their own.
 *
 * arrows that share a box run along the same line for part of their way, so the
 * natural place for one's words can be taken by another's. Each arrow, in the
 * order written, takes the first of its places that nothing is painted over;
 * one with none left keeps its first, since words in a crowd still say more
 * than none.
 * @param routed every arrow with the places it may use, best first
 * @param width the drawing's width, in px, which nothing may leave
 * @returns the arrows, each with its words and questions placed
 */
export function settleCaptions(
  routed: { edge: RoutedEdge; spots: [Spot, ...Spot[]] }[],
  width: number,
): PlacedEdge[] {
  const taken: Area[] = [];

  return routed.map(({ edge, spots }) => {
    const isFree = (spot: Spot): boolean =>
      areasOf(edge, spot).every(
        (area) =>
          area.left >= 0 &&
          area.right <= width &&
          !taken.some((other) => overlap(area, other)),
      );
    const spot = spots.find(isFree) ?? spots[0];
    taken.push(...areasOf(edge, spot));

    return {
      ...edge,
      ...(edge.label === undefined ? {} : { caption: spot.caption }),
      pinsAt: pinsIn(edge, spot),
    };
  });
}
