import { describe, expect, it } from "vitest";

import { RenderError } from "./error.ts";
import { renderPicture } from "./picture.ts";

import type { Comparison, LifespanRow, Picture, TimeRow } from "./types/picture.ts";
import type { Question } from "./vocabulary.ts";

/** a question between two answers, which every picture here compares. */
const CHOICE = {
  type: "choice",
  id: "c",
  ref: "C1",
  label: "C",
  ask: "Which?",
  choices: [{ value: "wait" }, { value: "queue" }],
} as Question;

/** answers compared on a time scale the reader can drag past its limit. */
const TIME_BARS = {
  type: "time-bars",
  title: "What the caller sees",
  unit: "s",
  max: 90,
  key: { solid: "Waiting", hatched: "Working" },
  limit: { at: 60, label: "Gateway limit" },
  slider: { label: "This one takes", min: 4, value: 74 },
  rows: [
    { option: "wait", stretches: [{ is: "solid", to: "slider" }], note: "Back at {value} s.", past: "Timed out." },
    { option: "queue", stretches: [{ is: "hatched", to: "slider" }, { is: "solid", to: 1 }], note: "Told at {value} s." },
  ] as TimeRow[],
  caption: "Both work.",
  past: "The first breaks.",
} as const;

/** answers compared by the cases each one stops. */
const GATES = {
  type: "gates",
  title: "Which retries each stops",
  heading: "The same call arrives again",
  cases: [
    { label: "Two clicks", stoppedBy: ["queue"] },
    { label: "A restart", stoppedBy: ["queue", "wait"] },
  ],
} as const;

/** answers compared by how long each keeps something. */
const LIFESPANS = {
  type: "lifespans",
  title: "How long each keeps it",
  marks: [{ label: "30 days", at: 40 }, { label: "7 years", at: 100 }],
  rows: [
    { until: "7 years", note: "Kept by law either way." },
    { option: "wait", until: "30 days", note: "Gone after a month." },
    { option: "queue", until: "7 years", tone: "bad", note: "A leak in year six still hurts." },
  ] as LifespanRow[],
} as const;

/** answers compared by where each one sends things. */
const ROUTES = {
  type: "routes",
  title: "Who hears about it",
  from: ["Backlog"],
  to: ["Platform", "Billing"],
  rows: [
    { option: "wait", links: [{ from: "Backlog", to: "Platform" }] },
    { option: "queue", links: [{ from: "Backlog", to: "Billing", wrong: "can't fix it" }] },
  ],
} as const;

/**
 * draws a picture beside the two-answer question
 * @param picture the picture, whole or broken on purpose
 * @param question the question it sits in
 * @returns the picture as HTML
 */
function html(picture: object, question: Question = CHOICE): string {
  return renderPicture(
    { ...question, picture: picture as unknown as Picture },
    "q",
    (block) => `<drawn>${block.type}</drawn>`,
  );
}

/**
 * reads why a picture is refused
 * @param picture the picture
 * @param question the question it sits in
 * @returns the refusal's message
 */
function refusal(picture: object, question?: Question): string {
  try {
    html(picture, question);
  } catch (error) {
    if (error instanceof RenderError) return error.message;
    throw error;
  }

  return "rendered";
}

describe("fn:renderPicture", () => {
  it("should draw nothing for a question that carries none", () => {
    expect(renderPicture(CHOICE, "q", () => "drawn")).toBe("");
  });

  it("should hand a block the author brought to its own renderer", () => {
    expect(html({ type: "svg", src: "a.svg", alt: "A" })).toBe("<drawn>svg</drawn>");
  });

  it("should refuse a comparison on a question that offers no answers", () => {
    const note = { type: "note", id: "n", ref: "N1", label: "N", ask: "?" } as Question;

    expect(refusal(GATES, note)).toContain("note offers none to compare");
  });

  it("should compare a scale's positions", () => {
    const scale = {
      type: "scale", id: "s", ref: "S1", label: "S", ask: "?", points: [{ value: "wait" }, { value: "queue" }],
    } as Question;

    expect(html(GATES, scale)).toContain('data-o="2"');
  });

  it.each<[string, Comparison | object]>([
    ["time-bars", { ...TIME_BARS, rows: TIME_BARS.rows.slice(0, 1) }],
    ["lifespans", { ...LIFESPANS, rows: LIFESPANS.rows.slice(0, 2) }],
    ["routes", { ...ROUTES, rows: ROUTES.rows.slice(0, 1) }],
  ])("should refuse %s that leave an answer out, naming it", (_, picture) => {
    expect(refusal(picture)).toContain('leaves out "queue"');
  });

  it.each<[string, object]>([
    ["time-bars", { ...TIME_BARS, rows: [{ ...TIME_BARS.rows[0], option: "nap" }] }],
    ["gates", { ...GATES, cases: [{ label: "Two clicks", stoppedBy: ["nap"] }] }],
    ["lifespans", { ...LIFESPANS, rows: [{ ...LIFESPANS.rows[1], option: "nap" }] }],
    ["routes", { ...ROUTES, rows: [{ ...ROUTES.rows[0], option: "nap" }] }],
  ])("should refuse %s naming an answer the question never offers", (_, picture) => {
    expect(refusal(picture)).toContain('"nap" is not an answer to this question');
  });
});

describe("answers on a time scale", () => {
  it("should break a row at the limit once the slider stands past it", () => {
    const page = html(TIME_BARS);

    expect(page).toContain("Timed out.");
    expect(page).toContain("The first breaks.");
  });

  it("should fill in where the slider stands", () => {
    expect(html(TIME_BARS)).toMatch(/Told at <[^>]+>74<\/[^>]+> s\./);
  });

  it.each<[string, object, string]>([
    ["a scale with no length", { ...TIME_BARS, max: 0 }, "required a number above 0"],
    ["a limit off the scale", { ...TIME_BARS, limit: { at: 91, label: "L" } }, "limit.at: required a number from 0 to 90"],
    ["a stretch that follows a slider it lacks", { ...TIME_BARS, slider: undefined }, "follows a slider this picture does not have"],
    ["a row past a limit it lacks", { ...TIME_BARS, limit: undefined }, "sets no limit to pass"],
  ])("should refuse %s", (_, picture, reason) => {
    expect(refusal(picture)).toContain(reason);
  });
});

describe("answers on a time scale with nothing to drag", () => {
  /** each answer's own time, fixed. */
  const FIXED = {
    ...TIME_BARS,
    slider: undefined,
    rows: ["wait", "queue"].map((option) => ({
      option, stretches: [{ is: "solid", to: 30 }], note: "Back at 30 s.",
    })),
  };

  it("should draw the limit and no slider", () => {
    const drawn = html(FIXED);

    expect(drawn).toContain("Gateway limit, 60 s");
    expect(drawn).toContain('data-past="false"');
    expect(drawn).not.toContain("data-cmp-slide");
    expect(drawn).not.toContain("--value");
  });

  it("should draw neither where the picture names no limit", () => {
    const drawn = html({ ...FIXED, limit: undefined });

    expect(drawn).not.toContain("cmp-limit-name");
    expect(drawn).not.toContain("data-past");
  });

  it("should refuse a sentence that prints a value no slider moves", () => {
    const rows = FIXED.rows.map((row) => ({ ...row, note: "Back at {value} s." }));

    expect(refusal({ ...FIXED, rows })).toContain("rows[0]: prints {value}");
    expect(refusal({ ...FIXED, caption: "At {value} s both work." })).toContain("picture: prints {value}");
  });

  it("should mark only the ends of a scale longer than any step it counts in", () => {
    const drawn = html({ ...FIXED, max: 9000, limit: undefined });

    expect(drawn.match(/9000/g)?.length).toBeGreaterThan(0);
    expect(drawn).not.toContain(">1000<");
  });
});

describe("answers by the cases each stops", () => {
  it("should say in words what happens to every case and total it", () => {
    const page = html(GATES);

    expect(page.match(/Gets through/g)).toHaveLength(1);
    expect(page.match(/>Stopped<\/span>/g)).toHaveLength(3);
    expect(page).toContain("1 of 2");
    expect(page).toContain("2 of 2");
  });
});

describe("answers by how long each keeps something", () => {
  it("should end every bar at the mark it names", () => {
    const page = html(LIFESPANS);

    expect(page).toContain("width:40%");
    expect(page.match(/width:100%/g)).toHaveLength(2);
  });

  it("should refuse a bar ending at a mark the line never shows", () => {
    expect(
      refusal({ ...LIFESPANS, rows: [{ option: "wait", until: "a year", note: "?" }] }),
    ).toContain("until");
  });
});

describe("answers by where each sends things", () => {
  it("should say why a destination is wrong", () => {
    expect(html(ROUTES)).toContain("can&#39;t fix it");
  });

  it("should refuse a destination the picture never draws", () => {
    expect(
      refusal({ ...ROUTES, rows: [{ option: "wait", links: [{ from: "Backlog", to: "Sales" }] }] }),
    ).toContain("links[0].to");
  });
});
