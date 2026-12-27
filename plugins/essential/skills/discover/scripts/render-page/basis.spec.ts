import { describe, expect, it } from "vitest";

import { buildAssets } from "./bundle.ts";
import { RenderError } from "./error.ts";
import { renderPage } from "./page.ts";

import type { Block, PageData, Section } from "./types.ts";
import type { PageKind } from "./types/page.ts";

const assets = await buildAssets();

/** the reason a board gives for an answer that costs nothing to take back. */
const EASY = { how: "easy", why: "One setting turns it off." } as const;

/**
 * builds a choice between two answers, the first of them recommended
 * @param id the question's id, which is its citation code too
 * @param overrides fields beyond the ones every choice here shares
 * @returns the question
 */
function choice(id: string, overrides: object = {}): Block {
  return {
    type: "choice",
    id,
    ref: id,
    label: id,
    ask: "Which?",
    undo: EASY,
    choices: [{ value: "one", tags: ["Recommended"] }, { value: "two" }],
    ...overrides,
  } as Block;
}

/**
 * builds a section holding the given questions
 * @param id the section's id
 * @param blocks its questions
 * @param overrides section fields beyond the blocks
 * @returns the section
 */
function section(id: string, blocks: Block[], overrides: Partial<Section> = {}): Section {
  return { id, label: id, title: id, lede: "Why it holds.", blocks, ...overrides };
}

/**
 * builds a section that states a principle against the first question's second answer
 * @param blocks its questions
 * @param overrides section fields beyond the blocks
 * @returns the section
 */
function principle(blocks: Block[], overrides: Partial<Section> = {}): Section {
  return section("p", blocks, {
    principle: { against: { question: "C1", options: ["two"] } },
    ...overrides,
  });
}

/**
 * renders a board of the given sections
 * @param sections the board's sections, in reading order
 * @param kind the board's presentation kind
 * @returns the page as HTML
 */
function html(sections: Section[], kind: PageKind = "guided-interview"): string {
  const data: PageData = {
    kind,
    id: "fixture",
    action: "Interview",
    title: "Fixture",
    masthead: { eyebrow: "e", headline: "h", lede: "l" },
    sections,
    reply: { heading: "Reply", template: "{{answers}}" },
  };

  return renderPage(data, assets);
}

/**
 * reads why a board is refused
 * @param sections the board's sections
 * @param kind the board's presentation kind
 * @returns the refusal, or a note that there was none
 */
function refusal(sections: Section[], kind?: PageKind): string {
  try {
    html(sections, kind);
  } catch (error) {
    if (error instanceof RenderError) return error.message;
    throw error;
  }

  return "rendered";
}

/** five questions, the fewest a board needs a principle for. */
const FIVE = ["C1", "C2", "C3", "C4", "C5"];

describe("when a board has to state a principle", () => {
  it("should refuse five questions with none, saying how many it counted", () => {
    expect(refusal([section("s", FIVE.map((id) => choice(id)))])).toContain(
      "asks 5 questions and states no principle",
    );
  });

  it("should accept four questions with none", () => {
    expect(refusal([section("s", FIVE.slice(1).map((id) => choice(id)))])).toBe("rendered");
  });

  it("should not count a question the reader may leave alone", () => {
    const optional = { type: "note", response: "follow-up", id: "N5", ref: "N5", label: "N", ask: "?" } as Block;

    expect(
      refusal([section("s", [...FIVE.slice(0, 4).map((id) => choice(id)), optional])]),
    ).toBe("rendered");
  });

  it("should let a principle hold one question and leave the rest outside it", () => {
    const page = html([
      principle([choice("C1")]),
      section("rest", FIVE.slice(1).map((id) => choice(id))),
    ]);

    expect(page).toContain("Principle 1 of 1");
    expect(page).toContain("Not covered by a principle");
  });

  it("should keep a section's own eyebrow beside where it belongs", () => {
    const page = html([
      { ...principle([choice("C1")]), eyebrow: "Contract" },
      { ...section("rest", FIVE.slice(1).map((id) => choice(id))), eyebrow: "Operations" },
    ]);

    expect(page).toContain('<p class="section-no">Principle 1 of 1 · Contract</p>');
    expect(page).toContain('<p class="section-no">Not covered by a principle · Operations</p>');
  });

  it("should refuse a principle that holds nothing for the reader to settle", () => {
    expect(
      refusal([principle([]), section("rest", FIVE.map((id) => choice(id)))]),
    ).toContain("sections[0].blocks: a principle holds the questions it bears on");
  });

  it("should draw a small board that states a principle without an index", () => {
    const page = html([principle([choice("C1")])]);

    expect(page).toContain('data-principle="1"');
    expect(page).not.toContain('<aside class="spine"');
  });
});

describe("what a principle argues against", () => {
  it.each([
    ["a question the board never asks", { question: "C9", options: ["two"] }, "is not a choice, scale or decision on this board"],
    ["an answer the question never offers", { question: "C1", options: ["three"] }, "principle.against.options[0]"],
    ["no answer at all", { question: "C1", options: [] }, "principle.against.options"],
  ])("should refuse %s", (_, against, reason) => {
    expect(refusal([principle([choice("C1")], { principle: { against } })])).toContain(reason);
  });

  it("should refuse a question whose answers cannot be argued against", () => {
    const note = { type: "note", id: "N1", ref: "N1", label: "N", ask: "?" } as Block;

    expect(
      refusal([principle([note], { principle: { against: { question: "N1", options: ["x"] } } })]),
    ).toContain("is not a choice, scale or decision on this board");
  });

  it("should refuse a principle that never says why it holds", () => {
    const [held] = [principle([choice("C1", { case: "What it is." })])];
    delete held.lede;

    expect(refusal([held])).toContain("a principle says why it holds in its lede");
  });

  it("should cite the answer by the letter its row wears", () => {
    expect(html([principle([choice("C1")])])).toContain("option B, “two”");
  });

  it("should cite a scale's answer by its position", () => {
    const scale = {
      type: "scale", id: "S1", ref: "S1", label: "S", ask: "?", points: [{ value: "none" }, { value: "all" }],
    } as Block;

    expect(
      html([principle([scale], { principle: { against: { question: "S1", options: ["all"] } } })]),
    ).toContain("position 2, “all”");
  });

  it("should let a board of approvals alone state one, against the words on a button", () => {
    const approvals = FIVE.map(
      (id) =>
        ({ type: "decision", id, ref: id, label: id, ask: "A defect?", undo: EASY, labels: { change: "Not a defect" } }) as Block,
    );
    const against = { question: "C1", options: ["Not a defect"] };

    expect(html([principle(approvals, { principle: { against } })])).toContain(
      '<a href="#qs-C1">C1</a> “Not a defect”',
    );
  });
});

describe("what taking an answer back costs", () => {
  it("should refuse a recommended answer that does not say", () => {
    expect(refusal([section("s", [choice("C1", { undo: undefined })])])).toContain(
      "C1 recommends an answer without saying what taking it back costs",
    );
  });

  it("should refuse an approval that does not say, since a decision recommends itself", () => {
    const decision = { type: "decision", id: "D1", ref: "D1", label: "D", ask: "Ship?" } as Block;

    expect(refusal([section("s", [decision])])).toContain("D1 recommends an answer");
  });

  it("should not ask it of a question that recommends nothing", () => {
    const open = choice("C1", { undo: undefined, choices: [{ value: "one" }, { value: "two" }] });

    expect(refusal([section("s", [open])])).toBe("rendered");
  });

  it("should refuse a cost it cannot read", () => {
    expect(
      refusal([section("s", [choice("C1", { undo: { how: "medium", why: "Some work." } })])]),
    ).toContain("undo.how");
  });

  it("should print the cost beside the question and its reason inside it", () => {
    const page = html([section("s", [choice("C1")])]);

    expect(page).toContain("Easy to undo");
    expect(page).toContain("Easy. One setting turns it off.");
  });
});

describe("which questions agreeing with a principle may answer", () => {
  it("should mark one that is recommended and easy to undo", () => {
    expect(html([principle([choice("C1", { follows: true })])])).toContain(
      'data-question-mark="follows"',
    );
  });

  it("should leave an unmarked question to the reader", () => {
    expect(html([principle([choice("C1")])])).toContain('data-question-mark="call"');
  });

  it.each([
    ["is hard to undo", { undo: { how: "hard", why: "Data is rewritten." } }, "hard to undo"],
    ["recommends two answers", { choices: [{ value: "one", tags: ["Recommended"] }, { value: "two", tags: ["Recommended"] }] }, "more than one answer"],
    ["recommends what the principle rules out", { choices: [{ value: "one" }, { value: "two", tags: ["Recommended"] }] }, "argues against the answer it recommends"],
    ["recommends no answer", { choices: [{ value: "one" }, { value: "two" }] }, "recommends no answer"],
    ["may be left alone", { response: "follow-up" }, "a follow-up asks for something extra"],
    ["is also the reader's call", { yourCall: "Only you know the team." }, "also says why it is the reader's call"],
  ])("should refuse one that %s", (_, overrides, reason) => {
    expect(refusal([principle([choice("C1", { follows: true, ...overrides })])])).toContain(reason);
  });

  it("should refuse one under no principle", () => {
    expect(refusal([section("s", [choice("C1", { follows: true })])])).toContain(
      "its section states no principle",
    );
  });
});

describe("a question that rests on an earlier answer", () => {
  it("should say which answer it needs, in words and as a link", () => {
    const page = html([
      section("s", [choice("C1"), choice("C2", { onlyIf: { question: "C1", answer: "two" } })]),
    ]);

    expect(page).toContain('Matters only if <a href="#qs-C1">C1</a> is “two”.');
    expect(page).toContain('data-depends-reason="C1 is not two"');
  });

  it("should say which answer makes it unnecessary", () => {
    const page = html([
      section("s", [choice("C1"), choice("C2", { unless: { question: "C1", answer: "two" } })]),
    ]);

    expect(page).toContain('Not needed if <a href="#qs-C1">C1</a> is “two”.');
  });

  it("should say which question to answer first", () => {
    expect(html([section("s", [choice("C1"), choice("C2", { after: "C1" })])])).toContain(
      'Answer <a href="#qs-C1">C1</a> first.',
    );
  });

  it.each([
    ["a later question", [choice("C1", { after: "C2" }), choice("C2")]],
    ["itself", [choice("C1", { after: "C1" })]],
    ["a question the board never asks", [choice("C1", { onlyIf: { question: "C9", answer: "one" } })]],
  ])("should refuse one resting on %s", (_, blocks) => {
    expect(refusal([section("s", blocks)])).toContain("names no question that comes before this one");
  });

  it("should refuse an answer the earlier question never offers", () => {
    expect(
      refusal([
        section("s", [choice("C1"), choice("C2", { onlyIf: { question: "C1", answer: "three" } })]),
      ]),
    ).toContain("onlyIf.answer");
  });

  it("should refuse two conditions on one question", () => {
    const both = { question: "C1", answer: "one" };

    expect(
      refusal([section("s", [choice("C1"), choice("C2", { onlyIf: both, unless: both })])]),
    ).toContain("carries both onlyIf and unless");
  });
});

describe("a board written wrong", () => {
  it("should be refused at the section that is missing", () => {
    expect(refusal([null as unknown as Section])).toContain("sections[0]");
  });

  it.each([
    ["choice", "choices"],
    ["scale", "points"],
    ["checklist", "options"],
  ])("should be refused at a %s that offers no %s", (type, field) => {
    const bare = { type, id: "Q1", ref: "Q1", label: "Q", ask: "Which?" } as unknown as Block;

    expect(refusal([section("s", [bare])])).toContain(`sections[0].blocks[0].${field}`);
  });
});

/** two answers that need describing, which is what a picture is asked of. */
const DESCRIBED = {
  choices: [{ value: "one", summary: "Slow.", tags: ["Recommended"] }, { value: "two" }],
};

/** a picture showing both answers. */
const GATES = {
  type: "gates",
  title: "What each stops",
  heading: "A retry arrives",
  cases: [{ label: "Twice at once", stoppedBy: ["one"] }],
};

describe("described answers", () => {
  it.each(["summary", "pros", "cons"])("should be refused when a %s comes with no picture", (field) => {
    const held = field === "summary" ? "Slow." : ["Slow."];
    const choices = [{ value: "one", [field]: held }, { value: "two" }];

    expect(refusal([section("s", [choice("C1", { choices })])])).toContain(
      "shows no picture of them side by side",
    );
  });

  it("should be accepted with a picture", () => {
    expect(html([section("s", [choice("C1", { ...DESCRIBED, picture: GATES })])])).toContain(
      'data-cmp="gates"',
    );
  });

  it("should be accepted with a reason, which the page prints", () => {
    expect(
      html([section("s", [choice("C1", { ...DESCRIBED, noPicture: "They differ only in who signs." })])]),
    ).toContain("No picture: They differ only in who signs.");
  });

  it("should be refused with a picture and a reason for having none", () => {
    expect(
      refusal([section("s", [choice("C1", { ...DESCRIBED, picture: GATES, noPicture: "None helps." })])]),
    ).toContain("carries both a picture and a reason for having none");
  });

  it("should not count a table as a picture", () => {
    const table = { type: "table", columns: ["A"], rows: [[{ text: "one" }]] };

    expect(refusal([section("s", [choice("C1", { ...DESCRIBED, picture: table })])])).toContain(
      "picture.type",
    );
  });

  it("should not count panels of words as a picture", () => {
    const words = { label: "L", blocks: [{ type: "prose", text: "Slow." }] };
    const drawn = { label: "L", blocks: [{ type: "disclosure", summary: "S", open: true, blocks: [{ type: "mermaid", alt: "A", source: "graph LR; a-->b" }] }] };
    const picture = { type: "variants", items: [drawn, words] };

    expect(refusal([section("s", [choice("C1", { ...DESCRIBED, picture })])])).toContain(
      "picture.items[1]: draws nothing",
    );
  });

  it("should be refused at a picture of panels that holds none", () => {
    expect(
      refusal([section("s", [choice("C1", { ...DESCRIBED, picture: { type: "variants" } })])]),
    ).toContain("picture.items");
  });

  it("should leave answers that need no describing alone", () => {
    expect(refusal([section("s", [choice("C1")])])).toBe("rendered");
  });
});

describe("an ADR explained on a decision explainer", () => {
  const drawing: Block = {
    type: "diagram",
    title: "Lookup",
    nodes: [{ id: "a", label: "A", layer: 0 }, { id: "b", label: "B", layer: 1 }],
    edges: [{ from: "a", to: "b", label: "asks" }],
  };

  /**
   * builds the follow-up that ends a decision's section
   * @param ref the decision's citation code
   * @returns the question
   */
  function followUp(ref: string): Block {
    return { type: "decision", response: "follow-up", default: "approve", id: ref, ref, label: ref, ask: "More?" } as Block;
  }

  it.each(["ADR-7", "A100"])("should refuse %s with no drawing in its section", (ref) => {
    const table = { type: "table", columns: ["A"], rows: [[{ text: "one" }]] } as Block;

    expect(refusal([section("s", [table, followUp(ref)])], "decision-explainer")).toContain(
      `sections[0].blocks: ${ref}`,
    );
  });

  it("should not count another section's drawing", () => {
    const sections = [section("a", [drawing, followUp("ADR-7")]), section("b", [followUp("ADR-8")])];

    expect(refusal(sections, "decision-explainer")).toContain("sections[1].blocks: ADR-8");
  });

  it("should not share a section, where one drawing would serve both", () => {
    expect(refusal([section("s", [drawing, followUp("ADR-7"), followUp("ADR-8")])], "decision-explainer")).toContain(
      "sections[0].blocks: ADR-7, ADR-8",
    );
  });

  it("should be accepted with a drawing in its section", () => {
    expect(refusal([section("s", [drawing, followUp("ADR-7")])], "decision-explainer")).toBe("rendered");
  });

  it.each(["L1", "A1"])("should leave local decision %s alone", (ref) => {
    expect(refusal([section("s", [followUp(ref)])], "decision-explainer")).toBe("rendered");
  });

  it("should leave other kinds of board alone", () => {
    expect(refusal([section("s", [followUp("ADR-7")])])).toBe("rendered");
  });
});

describe("a question inside another question", () => {
  it("should be refused in its background, where both would share one answer", () => {
    expect(
      refusal([section("s", [choice("C1", { background: [choice("C2")] })])]),
    ).toContain("background[0]: C2 is asked inside another question");
  });
});
