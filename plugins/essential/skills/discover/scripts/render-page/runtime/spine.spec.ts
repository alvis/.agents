import { describe, expect, it, vi } from "vitest";

import { openBoard } from "../../board-support.ts";
import { buildAssets } from "../bundle.ts";
import { MOST_LISTED } from "./spine.ts";

import type { Board, Setting } from "../../board-support.ts";
import type { StubElement } from "../../dom-support.ts";
import type { Block, PageData, Section } from "../types.ts";

const assets = await buildAssets();

/**
 * builds a choice whose first answer is recommended, or one the board leaves to the reader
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
    choices: [{ value: "one" }, { value: "two" }],
    ...overrides,
  } as Block;
}

/** the first question, whose answer decides whether the second matters. */
const FIRST = choice("C1", {
  follows: true,
  undo: { how: "easy", why: "One setting." },
  choices: [{ value: "one", tags: ["Recommended"] }, { value: "two" }],
});

/**
 * opens a board under two principles, one question of which rests on the first
 * @param setting what the page is opened in
 * @param more how many questions the second principle holds
 * @param after sections after the two principles
 * @returns the board
 */
function openIndexed(setting: Setting = {}, more = 3, after: Section[] = []): Board {
  const rest = [...Array(more).keys()].map((index) => choice(`D${index + 1}`));
  const data: PageData = {
    kind: "guided-interview",
    id: "fixture",
    action: "Interview",
    title: "Fixture",
    masthead: { eyebrow: "e", headline: "h", lede: "l" },
    sections: [
      {
        id: "p1", label: "P1", title: "First", lede: "Why.",
        principle: { against: { question: "C1", options: ["two"] } },
        blocks: [FIRST, choice("C2", { onlyIf: { question: "C1", answer: "two" } })],
      },
      {
        id: "p2", label: "P2", title: "Second", lede: "Why.",
        principle: { against: { question: "D1", options: ["two"] } },
        blocks: [...rest, { type: "note", id: "N1", ref: "N1", label: "Words", ask: "Anything?", response: "follow-up" } as Block],
      },
      ...after,
    ],
    reply: { heading: "Reply", template: "{{answers}}" },
  };

  return openBoard(data, assets, setting);
}

/**
 * reads whether the panel behind the bar can be reached
 * @param board the open board
 * @returns whether it is inert
 */
function isShut(board: Board): boolean {
  return board.find("#drawer-panel").hasAttribute("inert");
}

describe("the index beside a wide page", () => {
  it("should stand open with nothing to toggle", () => {
    const board = openIndexed();

    board.find("[data-drawer-toggle]").click();

    expect(isShut(board)).toBe(false);
    expect(board.find("[data-spine]").dataset.open).toBe("false");
  });

  it("should count what is answered, leaving out what an answer made unnecessary", () => {
    const board = openIndexed();
    const said = (): string[] => board.all("[data-progress]").map(({ textContent }) => textContent);
    expect(new Set(said())).toEqual(new Set(["0 of 6 answered"]));

    board.find('[data-question-id="C1"] input[value="one"]').click();

    expect(new Set(said())).toEqual(new Set(["1 of 5 answered"]));
    expect(board.find('[data-segment="C2"]').getAttribute("data-status")).toBe("unneeded");
    expect(board.find('[data-spine-link="C1"]').querySelector("[data-spine-state]")!.textContent).toBe(
      "Confirmed: one",
    );
  });

  it("should mark the section being read beside the question that is open", () => {
    const board = openIndexed({}, 3, [
      { id: "after", label: "After", title: "After", lede: "Why.", blocks: [{ type: "prose", text: "Read this." }] as Block[] },
    ]);

    board.reach("p2");
    board.reach("after");

    expect(
      board.all('[aria-current="location"]').map((link) => link.getAttribute("href")),
    ).toStrictEqual(["#s-after"]);
    expect(board.all('[data-spine-link][aria-current="true"]')).toHaveLength(1);
  });

  it("should lead each count to the first question still waiting for it", () => {
    const board = openIndexed();
    const judged = board.find('[data-triage="call"]');
    const settled = board.find('[data-triage="follows"]');

    board.find('[data-question-id="C1"] input[value="one"]').click();
    board.find('[data-question-id="D1"] input[value="two"]').click();

    expect(judged.querySelector("[data-triage-count]")!.textContent).toBe("2");
    expect(judged.getAttribute("href")).toBe("#qs-D2");
    expect(judged.dataset.settled).toBe("false");
    // nothing is left to lead to, so it says so and stays where it was
    expect(settled.dataset.settled).toBe("true");
    expect(settled.getAttribute("href")).toBe("#qs-C1");
  });

  it("should offer every recommended answer still open in one press", () => {
    const board = openIndexed();
    const rest = board.find("[data-approve-rest]");
    vi.stubGlobal("window", { ...window, confirm: () => true });
    expect(rest.textContent).toBe("Approve 1 recommended answer");

    rest.click();

    expect(board.find('[data-ask="C1"]').dataset.status).toBe("confirmed");
    expect(rest.hidden).toBe(true);
  });

  it("should mark the question whose card is open", () => {
    const board = openIndexed();
    const marked = (): string[] =>
      board.all('[data-spine-link][aria-current="true"]').map(({ dataset }) => dataset.spineLink!);
    expect(marked()).toEqual(["C1"]);

    board.find('[data-ask="D2"]').querySelector("summary")!.click();

    expect(marked()).toEqual(["D2"]);
  });

  it("should list only the principle being read once the board is long", () => {
    const board = openIndexed({}, MOST_LISTED);
    const listed = (): boolean[] => board.all("[data-spine-asks]").map(({ hidden }) => !hidden);
    expect(listed()).toEqual([true, false]);

    board.find('[data-ask="D2"]').querySelector("summary")!.click();
    expect(listed()).toEqual([false, true]);

    // with every card shut the reader is in none of them, so the first is offered
    board.find('[data-ask="D2"]').open = false;
    expect(listed()).toEqual([true, false]);
  });
});

describe("a section that asks nothing", () => {
  it("should be in the index as a plain link, however long the board", () => {
    const board = openIndexed({}, MOST_LISTED, [
      { id: "notes", label: "Notes", title: "Notes", lede: "Read only.", blocks: [{ type: "prose", text: "Words." }] },
    ]);
    const group = board.all(".spine-group").at(-1)!;

    expect(group.querySelector("a")!.getAttribute("href")).toBe("#s-notes");
    expect(group.querySelector("[data-spine-asks]")).toBeNull();
  });
});

describe("the index on a narrow page", () => {
  it("should open over the page, put the keyboard in it, and shut again", () => {
    const board = openIndexed({ wide: false });
    const toggle = board.find("[data-drawer-toggle]");
    expect(isShut(board)).toBe(true);

    toggle.click();
    expect(isShut(board)).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(board.find("[data-drawer-hint]").textContent).toBe("Close");
    expect(board.find("#drawer-panel").querySelector("a,button")!.focused).toBe(true);

    toggle.click();
    expect(isShut(board)).toBe(true);
  });

  it("should get out of the way of a link the reader follows", () => {
    const board = openIndexed({ wide: false });
    board.find("[data-drawer-toggle]").click();

    board.find('[data-spine-link="D1"]').click();

    expect(isShut(board)).toBe(true);
    expect(board.find("#qs-D1").focused).toBe(true);
  });

  it("should stay open for a press that leads nowhere", () => {
    const board = openIndexed({ wide: false });
    board.find("[data-drawer-toggle]").click();

    board.find(".spine-head").click();

    expect(isShut(board)).toBe(false);
  });

  it("should shut on Escape and give the keyboard back to its button", () => {
    const board = openIndexed({ wide: false });
    const toggle = board.find("[data-drawer-toggle]");
    toggle.click();

    board.key("Tab");
    expect(isShut(board)).toBe(false);
    board.key("Escape");

    expect(isShut(board)).toBe(true);
    expect(toggle.focused).toBe(true);
  });

  it("should not come back open after the window was wide in between", () => {
    const board = openIndexed({ wide: false });
    board.find("[data-drawer-toggle]").click();

    board.resize(true);
    board.resize(false);

    expect(isShut(board)).toBe(true);
  });
});

/**
 * finds the link at a card's foot that leads on from it
 * @param board the open board
 * @param id the question the card asks
 * @returns the link
 */
function nextOf(board: Board, id: string): StubElement {
  return board.find(`[data-question-id="${id}"]`).querySelector("[data-ask-next]")!;
}

describe("moving on from a card", () => {
  it("should lead to the next question still open, past the ones that are not", () => {
    const board = openIndexed();
    board.find('[data-question-id="C1"] input[value="one"]').click();

    // the second question is not needed once the first is answered this way
    expect(nextOf(board, "C1").getAttribute("href")).toBe("#qs-D1");
    expect(nextOf(board, "C1").textContent).toBe("Next open: D1 Label D1");
  });

  it("should lead round to an earlier question left open", () => {
    const board = openIndexed();
    board.find("#q-N1").value = "Nothing.";
    board.find("#q-N1").dispatch("input");

    expect(nextOf(board, "N1").getAttribute("href")).toBe("#qs-C1");
  });

  it("should lead to the reply once nothing is open", () => {
    const board = openIndexed();
    for (const id of ["C1", "D1", "D2", "D3"])
      board.find(`[data-question-id="${id}"] input[value="one"]`).click();
    board.find("#q-N1").value = "Nothing.";
    board.find("#q-N1").dispatch("input");
    const next = nextOf(board, "D3");
    expect(next.textContent).toBe("Read the reply");

    next.click();

    expect(board.find("[data-reply-dialog]").open).toBe(true);
  });

  it("should open the next question rather than the reply while one waits", () => {
    const board = openIndexed();

    nextOf(board, "C1").click();

    expect(board.find("[data-reply-dialog]").open).toBe(false);
  });
});

describe("opening every card at once", () => {
  it("should open them all, then go back to one at a time", () => {
    const board = openIndexed();
    const button = board.find("[data-open-all]");
    const open = (): number => board.all("[data-ask]").filter((card) => card.open).length;
    expect(open()).toBe(1);

    button.click();
    expect(open()).toBe(6);
    expect(button.textContent).toBe("One by one");
    // nothing is singled out, so the index marks nothing
    expect(board.all('[data-spine-link][aria-current="true"]')).toHaveLength(0);

    button.click();
    expect(open()).toBe(1);
    expect(board.all("[data-ask]").every((card) => card.getAttribute("name") === "asks")).toBe(true);
  });

  it.each([
    // the window here is 900px tall, and its upper half is where a reader reads
    ["keep the card being read", [-900, -400, 200, 700, 1200, 1700], "D1", false],
    ["bring back the start of a card being read further down", [-900, -400, 600, 1200, 1700, 2200], "C2", true],
    ["return to the first before any is reached", [500, 1000, 1500, 2000, 2500, 3000], "C1", false],
  ])("should %s on going back to one", (_, tops, id, isScrolled) => {
    const board = openIndexed();
    const button = board.find("[data-open-all]");
    button.click();
    for (const [index, card] of board.all("[data-ask]").entries())
      card.box = { ...card.box, top: tops[index]! };

    button.click();

    expect(
      board.all("[data-ask]").filter((card) => card.open).map(({ dataset }) => dataset.ask),
    ).toStrictEqual([id]);
    expect(board.find(`[data-ask="${id}"]`).scrolled).toBe(isScrolled);
  });
});

describe("opening a card under another", () => {
  it.each([
    ["keep the pressed row in place", "C2", 1, -900],
    ["leave the page alone when the press shuts its card", "C1", 0, 0],
  ])("should %s", (_, id, open, moved) => {
    const board = openIndexed();
    const card = board.find(`[data-ask="${id}"]`);
    card.box = { ...card.box, top: 1000 };

    card.querySelector("summary")!.click();
    // the card above it was 900px tall, and is now shut
    card.box = { ...card.box, top: 100 };
    board.settle();

    expect(board.all("[data-ask]").filter((held) => held.open)).toHaveLength(open);
    expect(board.scrolled()).toBe(moved);
  });
});

describe("printing the board", () => {
  it.each(["one at a time", "all at once"])(
    "should print every question of a board read %s, and leave it as it was",
    (reading) => {
      const board = openIndexed();
      if (reading === "all at once") board.find("[data-open-all]").click();
      const cards = (): [string | null, boolean][] =>
        board.all("[data-ask]").map((card) => [card.getAttribute("name"), card.open]);
      const before = cards();

      const printed = board.print().filter((fold) => fold.dataset.ask !== undefined);

      expect(printed).toHaveLength(6);
      expect(cards()).toStrictEqual(before);
    },
  );
});
