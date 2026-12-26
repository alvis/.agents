import { describe, expect, it } from "vitest";

import { openBoard } from "../../board-support.ts";
import { buildAssets } from "../bundle.ts";
import { storageKey } from "./store.ts";

import type { Board, Setting } from "../../board-support.ts";
import type { Block, PageData, Section } from "../types.ts";

const assets = await buildAssets();

/** what every recommendation here costs to take back. */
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
    label: `Label ${id}`,
    ask: "Which?",
    undo: EASY,
    choices: [{ value: "one", tags: ["Recommended"] }, { value: "two" }],
    ...overrides,
  } as Block;
}

/**
 * builds a board from its sections
 * @param sections the board's sections
 * @returns the board's data
 */
function boardOf(...sections: Section[]): PageData {
  return {
    kind: "guided-interview",
    id: "fixture",
    action: "Interview",
    title: "Fixture",
    masthead: { eyebrow: "e", headline: "h", lede: "l" },
    sections,
    reply: { heading: "Reply", template: "{{answers}}{{notes}}" },
  };
}

/** a principle over a question it settles, one that waits for that, and one it leaves. */
const PRINCIPLE: Section = {
  id: "p",
  label: "P",
  title: "Fail where people can see it",
  lede: "A hidden failure costs more.",
  principle: { against: { question: "C3", options: ["two"] } },
  blocks: [
    choice("C1", { follows: true }),
    choice("C3", { yourCall: "Only you know the budget." }),
    choice("C2", { follows: true, after: "C3" }),
  ],
};

/** questions of every other kind, none of them under a principle. */
const REST: Section = {
  id: "rest",
  label: "Rest",
  title: "The rest",
  lede: "Why.",
  blocks: [
    { type: "checklist", id: "K1", ref: "K1", label: "Checks", ask: "Which?", undo: EASY, options: [{ value: "logs", recommended: true }, { value: "alerts", recommended: true }, { value: "pages" }] },
    { type: "note", id: "N1", ref: "N1", label: "Words", ask: "Anything else?", nothing: "Nothing to add" },
  ] as Block[],
};

/**
 * opens the board of both sections
 * @param setting what the page is opened in
 * @returns the board
 */
function openBoth(setting?: Setting): Board {
  return openBoard(boardOf(PRINCIPLE, REST), assets, setting);
}

/**
 * reads where a question's row says it stands
 * @param board the open board
 * @param id the question
 * @returns the row's status and its words
 */
function rowOf(board: Board, id: string): [string | undefined, string] {
  const card = board.find(`[data-ask="${id}"]`);

  return [card.dataset.status, card.querySelector("[data-ask-state]")!.textContent];
}

describe("taking a side on a principle", () => {
  it("should answer what follows, leave the rest open, and say so in the reply", () => {
    const board = openBoth();

    board.find("[data-agree]").click();

    expect(rowOf(board, "C1")[0]).toBe("confirmed");
    expect(rowOf(board, "C2")[0]).toBe("suggested");
    expect(rowOf(board, "C3")[0]).toBe("suggested");
    expect(board.reply()).toContain("Fail where people can see it");
  });

  it("should take back only what agreeing filled in", () => {
    const board = openBoth();
    board.find('[data-question-id="C3"] input[value="one"]').click();

    board.find("[data-agree]").click();
    board.find("[data-agree]").click();

    expect(rowOf(board, "C1")[0]).toBe("suggested");
    expect(rowOf(board, "C3")[0]).toBe("confirmed");
  });

  it("should keep an answer the reader gave again themselves", () => {
    const board = openBoth();
    board.find("[data-agree]").click();

    board.find('[data-question-id="C1"] input[value="one"]').click();
    board.find("[data-agree]").click();

    expect(rowOf(board, "C1")[0]).toBe("confirmed");
  });

  it("should hold the side and its reason for the next visit", () => {
    const board = openBoth();
    board.find("[data-disagree]").click();
    const reason = board.find("[data-stance-reason]");
    reason.value = "Outages here are cheap.";
    reason.dispatch("input");

    const again = openBoth({ kept: board.kept });

    expect(board.kept[storageKey("fixture")]).toContain("Outages here are cheap.");
    expect(again.find("[data-stance-reason]").value).toBe("Outages here are cheap.");
    expect(again.find("[data-disagree]").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("a question that rests on a default", () => {
  it("should be settled by it before the reader has pressed anything", () => {
    const board = openBoard(
      boardOf({
        id: "s", label: "S", title: "S", lede: "Why.",
        blocks: [
          { type: "decision", id: "F1", ref: "F1", label: "Chase", ask: "Leave it?", response: "follow-up", default: "approve", undo: EASY } as Block,
          choice("C1", { unless: { question: "F1", answer: "Approve" } }),
        ],
      }),
      assets,
    );

    expect(rowOf(board, "F1")[0]).toBe("confirmed");
    expect(rowOf(board, "C1")[0]).toBe("unneeded");

    board.find('[data-verdict="change"]').click();

    expect(rowOf(board, "C1")[0]).toBe("suggested");
  });
});

describe("a card's own controls", () => {
  it("should ship hidden and show only the ones that would do something", () => {
    const board = openBoth();

    expect(board.find("[data-ask-accept]").hidden).toBe(false);
    expect(board.find("[data-ask-nothing]").hidden).toBe(false);
    // there is no answer yet for it to take back
    expect(board.all("[data-ask-clear]").every(({ hidden }) => hidden)).toBe(true);
  });

  it("should tick everything a checklist recommends", () => {
    const board = openBoth();

    board.find("[data-ask-accept]").click();

    expect(rowOf(board, "K1")).toEqual(["confirmed", "Confirmed: logs, alerts"]);
    expect(board.reply()).toContain("logs, alerts");
  });

  it("should answer in the words its button carries", () => {
    const board = openBoth();

    board.find("[data-ask-nothing]").click();

    expect(board.find("#q-N1").value).toBe("Nothing to add");
    expect(rowOf(board, "N1")[0]).toBe("answered");
  });

  it("should leave a question open again and keep the keyboard on it", () => {
    const board = openBoth();
    board.find('[data-question-id="C3"] input[value="two"]').click();
    const clear = board.find('[data-question-id="C3"]').querySelector("[data-ask-clear]")!;
    expect(clear.hidden).toBe(false);

    clear.click();

    expect(rowOf(board, "C3")[0]).toBe("suggested");
    expect(clear.hidden).toBe(true);
    expect(board.find("#qs-C3").focused).toBe(true);
    expect(board.find("#qs-C3").focusScrolled).toBe(false);
  });

  it("should bring a card opened near the foot of the window into view", () => {
    const board = openBoth();
    const card = board.find('[data-ask="N1"]');
    const row = card.querySelector("summary")!;
    card.open = false;
    card.box = { ...card.box, top: 800 };

    row.click();
    board.settle();

    expect(card.scrolled).toBe(true);
  });

  it("should not move the page for a card that opens in plain sight, or shuts", () => {
    const board = openBoth();
    const card = board.find('[data-ask="N1"]');
    const row = card.querySelector("summary")!;
    card.open = false;
    card.box = { ...card.box, top: 100 };

    row.click();
    board.settle();
    row.click();
    board.settle();

    expect(card.scrolled).toBe(false);
  });

  it.each([true, false])(
    "should leave a card, open %s, as it stands while the reader selects its name",
    (open) => {
      const board = openBoth();
      const card = board.find('[data-ask="N1"]');
      card.open = open;
      card.box = { ...card.box, top: 800 };

      board.select(card.querySelector(".ask-label") as typeof card);
      board.settle();

      expect(card.open).toBe(open);
      expect(card.scrolled).toBe(false);
    },
  );
});

describe("printing a card", () => {
  it("should print the background a question folds away, and fold it again", () => {
    const background = [{ type: "prose", text: "Every later answer rests on this one." }];
    const board = openBoard(
      boardOf({ ...REST, blocks: [choice("C1", { background })] }),
      assets,
    );
    const fold = board.find(".ask-background");
    expect(fold.open).toBe(false);

    expect(board.print()).toContain(fold);

    expect(fold.open).toBe(false);
  });
});

/** a question of every kind whose options a key can choose, one of them with more than ten. */
const KEYED: Section = {
  id: "keyed",
  label: "Keyed",
  title: "Keyed",
  lede: "Why.",
  blocks: [
    choice("C1"),
    { type: "checklist", id: "K1", ref: "K1", label: "Checks", ask: "Which?", options: [..."123456789"].map((value) => ({ value })).concat([{ value: "10" }, { value: "None" }]) },
    { type: "scale", id: "S1", ref: "S1", label: "Scale", ask: "How far?", undo: EASY, points: [{ value: "near", recommended: true }, { value: "far" }] },
    { type: "quiz", id: "Q1", ref: "Q1", label: "Quiz", ask: "Which holds?", explains: "keyed", options: [{ value: "this", correct: true }, { value: "that" }] },
    { type: "observations", id: "B1", ref: "B1", label: "Seen", ask: "Which land?", items: ["one", "two"].map((title) => ({ title, found: "Here.", impact: "This." })) },
  ] as Block[],
};

describe("answering from the keyboard", () => {
  it.each(["C1", "K1", "S1", "Q1", "B1"])(
    "should choose each option of %s by the key it shows",
    (id) => {
      const board = openBoard(boardOf(KEYED), assets);
      const field = board.find(`[data-question-id="${id}"]`);
      const options = field.querySelectorAll("input");

      const chosen = options.map((option) => {
        const shown = option.parent!.querySelector(".key")!.textContent;
        board.key(shown.toLowerCase(), field);

        return option.checked;
      });

      expect(chosen).toStrictEqual(options.map(() => true));
    },
  );

  it("should show no key on an answer past the last letter", () => {
    const many = { type: "checklist", id: "L1", ref: "L1", label: "Long", ask: "Which?", options: Array.from({ length: 24 }, (_, index) => ({ value: `answer ${index + 1}` })).concat([{ value: "None" }]) } as Block;
    const board = openBoard(boardOf({ ...KEYED, blocks: [many] }), assets);
    const options = board.find('[data-question-id="L1"]').querySelectorAll("input");

    board.key("z", board.find('[data-question-id="L1"]'));

    expect(
      options
        .slice(-2)
        .map((option) => [
          option.parent!.querySelector(".key")!.textContent,
          option.checked,
        ]),
    ).toStrictEqual([
      ["Z", true],
      ["", false],
    ]);
  });

  it("should answer the open question whose row holds focus", () => {
    const board = openBoard(boardOf(KEYED), assets);

    board.key("b", board.find('[data-ask="C1"] summary'));

    expect(board.find('[data-question-id="C1"] input[value="two"]').checked).toBe(true);
  });

  it("should move on from the row that holds focus", () => {
    const board = openBoard(boardOf(KEYED), assets);
    const row = board.find('[data-ask="S1"] summary');

    row.dispatch("focusin");
    board.key("j", row);

    expect(board.find('[data-question-id="Q1"]').focused).toBe(true);
  });
});
