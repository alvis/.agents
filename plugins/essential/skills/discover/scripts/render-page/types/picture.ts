// the four pictures that compare a question's answers on one scale, and the
// names of the blocks an author may bring instead.

/** one stretch of time on a `time-bars` row. */
export interface Stretch {
  /** `solid` is the thing the reader is comparing, `hatched` what goes on beside it */
  is: "solid" | "hatched";
  /** where it starts, in the picture's unit; defaults to 0 */
  from?: number;
  /** where it ends: a number, or `slider` for wherever the slider stands */
  to: number | "slider";
}

/** one answer's row in a `time-bars` picture. */
export interface TimeRow {
  /** the answer it draws, by its `value` */
  option: string;
  /** what happens, drawn left to right on the shared scale */
  stretches: Stretch[];
  /** what it means for the reader; `{value}` is where the slider stands */
  note: string;
  /**
   * what happens instead once the slider passes the limit.
   *
   * a row that states it stops at the limit and is drawn as broken there; a
   * row that does not is unaffected by the limit.
   */
  past?: string;
}

/** answers compared as bars on one time scale. */
export interface TimeBars {
  type: "time-bars";
  title: string;
  /** the unit written after every number, such as `s` */
  unit: string;
  /** the end of the scale */
  max: number;
  /** what a solid and a hatched stretch each mean */
  key: { solid: string; hatched?: string };
  /** a line every row is measured against */
  limit?: { at: number; label: string };
  /** a value the reader drags to see each answer change */
  slider?: { label: string; min: number; value: number };
  rows: TimeRow[];
  /** what to take from it; `past` replaces it once the slider passes the limit */
  caption?: string;
  past?: string;
}

/** answers compared by which cases each one stops. */
export interface Gates {
  type: "gates";
  title: string;
  /** the heading over the cases, such as `The same invoice arrives again` */
  heading: string;
  /** each case, with the answers that stop it, by their `value` */
  cases: { label: string; stoppedBy: string[] }[];
  caption?: string;
}

/** one answer's row in a `lifespans` picture. */
export interface LifespanRow {
  /** the answer it draws; a row without one is the same whatever is answered */
  option?: string;
  /** the mark the bar ends at, by its `label` */
  until: string;
  /** `bad` draws the bar as the cost it is */
  tone?: "bad";
  note: string;
}

/** answers compared by how long each keeps something. */
export interface Lifespans {
  type: "lifespans";
  title: string;
  /** the moments along the line, each at a percentage of its length */
  marks: { label: string; at: number }[];
  rows: LifespanRow[];
  caption?: string;
}

/** answers compared by where each one sends things. */
export interface Routes {
  type: "routes";
  title: string;
  /** what is sent, drawn down the left */
  from: string[];
  /** where it may go, drawn down the right */
  to: string[];
  rows: {
    /** the answer it draws, by its `value` */
    option: string;
    /** one arrow each, by the names above; `wrong` names why it is the wrong place */
    links: { from: string; to: string; wrong?: string }[];
  }[];
  caption?: string;
}

/** the four pictures the renderer draws from data. */
export type Comparison = TimeBars | Gates | Lifespans | Routes;

/** the comparison types, which only a question's `picture` may hold. */
export const COMPARISONS = ["time-bars", "gates", "lifespans", "routes"] as const;

/** the block types that count as a picture; a table is not one. */
export const DRAWINGS = [
  "diagram",
  "svg",
  "image",
  "embed",
  "mermaid",
  "variants",
] as const;
