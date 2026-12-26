import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installStances } from "./principle.ts";

import type { AnswerLine } from "./reply.ts";
import type { Stances } from "./principle.ts";
import type { SavedStance } from "./store.ts";

/** one question the page asks, before anyone answers it. */
interface Asked {
  /** its id, which is its citation code too */
  id: string;
  /** whether its principle settles it */
  follows?: boolean;
  /** the question to be answered first */
  after?: string;
}

/** a page with one principle and its questions, wired as the runtime wires it. */
interface Page {
  /** the answer each question holds, by id, empty while open */
  held: Record<string, string>;
  /** gives a question the reader's own answer, and redraws as the page would */
  answer: (id: string, value?: string) => void;
  /** the questions an earlier answer has made unnecessary */
  ruledOut: Set<string>;
  /** the side taken, as the page would save it */
  stances: Record<string, SavedStance>;
  /** the controls' own paint and reading */
  controls: Stances;
  /** the Agree button */
  agree: StubElement;
  /** the Disagree button */
  disagree: StubElement;
  /** what agreeing would do, in words */
  note: StubElement;
  /** where the reader says why they disagree */
  reason: StubElement;
}

/** the answer every question here recommends. */
const BOARD = "the board's";

/**
 * opens a page stating one principle over the given questions
 * @param asked the questions, in reading order
 * @param kind what kind of question they are
 * @returns the page, painted once
 */
function open(asked: Asked[], kind = "choice"): Page {
  const held = Object.fromEntries(asked.map(({ id }) => [id, ""]));
  const stances: Record<string, SavedStance> = {};
  const fields = asked.map(
    ({ id, after }) =>
      new StubElement("fieldset", { "data-question-id": id, "data-question-kind": kind, ...(after ? { "data-after": after } : {}) }),
  );
  const agree = new StubElement("button", { "data-agree": "" });
  const disagree = new StubElement("button", { "data-disagree": "" });
  const note = new StubElement("small", { "data-stance-note": "" });
  const reason = new StubElement("textarea", { "data-stance-reason": "" });
  const section = new StubElement(
    "section",
    { "data-section": "", "data-section-id": "p", "data-section-title": "Fail in sight", "data-principle": "1" },
    [new StubElement("div", { "data-stance": "", "data-against": "C1", "data-against-answers": '["theirs"]' }, [agree, disagree, note]), reason, ...fields],
  );
  const outside = new StubElement("section", {
    "data-section": "", "data-section-id": "rest", "data-section-title": "The rest",
  });
  const root = new StubElement("body", {}, [section, outside]);
  vi.stubGlobal("document", {
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  });

  const ruledOut = new Set<string>();
  const lines = (): AnswerLine[] =>
    asked.map(({ id, follows }) => ({
      ref: id,
      label: id,
      value: held[id] ?? "",
      response: "decision",
      recommended: [BOARD],
      touched: Boolean(held[id]),
      defaults: false,
      mark: follows ? "follows" : "call",
      section: "p",
      ruledOut: ruledOut.has(id) ? "C1 is no" : "",
    }));
  const idOf = (field: HTMLElement): string => field.dataset.questionId ?? "";
  const controls: Stances = installStances({
    fields: fields.map((field) => presentAs(field)),
    stances,
    accept: (field) => (held[idOf(field)] = BOARD),
    clear: (field) => (held[idOf(field)] = ""),
    refresh: () => controls.paint(lines()),
  });
  const answer = (id: string, value = "mine"): void => {
    held[id] = value;
    controls.release(presentAs(fields[asked.findIndex((ask) => ask.id === id)]!));
    controls.paint(lines());
  };
  controls.paint(lines());

  return { held, answer, ruledOut, stances, controls, agree, disagree, note, reason };
}

/**
 * opens a page whose principle settles two questions of three
 * @returns the page
 */
function openThree(): Page {
  return open([{ id: "C1" }, { id: "S2", follows: true }, { id: "K3", follows: true }]);
}

describe("fn:installStances", () => {
  it("should say before the press which answers it would accept", () => {
    const page = openThree();

    expect(page.agree.textContent).toBe("Agree, and accept S2 and K3");
    expect(page.note.textContent).toContain("C1 stays open: your call.");
  });

  it("should accept what follows from the principle and leave the rest open", () => {
    const page = openThree();
    page.agree.click();

    expect(page.held).toStrictEqual({ C1: "", S2: BOARD, K3: BOARD });
    expect(page.agree.getAttribute("aria-pressed")).toBe("true");
  });

  it("should never replace an answer the reader gave", () => {
    const page = openThree();
    page.answer("S2");
    page.agree.click();

    expect(page.held).toStrictEqual({ C1: "", S2: "mine", K3: BOARD });
  });

  it("should clear only what it filled in when the agreement is taken back", () => {
    const page = openThree();
    page.agree.click();
    page.answer("K3");
    page.agree.click();

    expect(page.held).toStrictEqual({ C1: "", S2: "", K3: "mine" });
    expect(page.stances).toStrictEqual({});
  });

  it("should clear what it filled in even while that question is not needed", () => {
    const page = openThree();
    page.agree.click();
    page.ruledOut.add("S2");
    page.controls.paint([]);
    page.disagree.click();

    // left behind, the answer would read as the reader's own once S2 is needed again
    expect(page.held.S2).toBe("");
  });

  it("should leave an answer alone once the reader has given it again themselves", () => {
    const page = openThree();
    page.agree.click();
    page.answer("K3", "");
    page.answer("K3", BOARD);
    page.agree.click();

    expect(page.held).toStrictEqual({ C1: "", S2: "", K3: BOARD });
  });

  it("should leave a question open that waits for another", () => {
    const page = open([{ id: "N1" }, { id: "K2", follows: true, after: "N1" }]);
    expect(page.note.textContent).toContain("K2 waits for N1.");

    page.agree.click();

    expect(page.held.K2).toBe("");
  });

  it("should say when the wait is over without answering for the reader", () => {
    const page = open([{ id: "N1" }, { id: "K2", follows: true, after: "N1" }]);
    page.agree.click();
    page.answer("N1");

    expect(page.note.textContent).toContain("K2 can be answered now.");
    expect(page.held.K2).toBe("");
  });

  it("should say an answer contradicts the principle the reader agreed with", () => {
    const page = openThree();
    page.agree.click();
    page.answer("C1", "theirs");

    expect(page.note.textContent).toContain("You agreed, but C1 is “theirs”");
    expect(page.controls.read()[0]?.conflict).toBe("C1 is “theirs”");
  });

  it("should not call an answer a contradiction for starting like one", () => {
    const page = openThree();
    page.agree.click();
    page.answer("C1", "theirs — with replicas");

    expect(page.controls.read()[0]?.conflict).toBe("");
  });

  it("should see past the note on a decision that contradicts the principle", () => {
    const page = open([{ id: "C1" }], "decision");
    page.agree.click();
    page.answer("C1", "theirs — once it is cheaper");

    expect(page.controls.read()[0]?.conflict).toContain("C1 is “theirs");
  });

  it("should not call it a contradiction where the reader disagreed", () => {
    const page = openThree();
    page.disagree.click();
    page.answer("C1", "theirs");

    expect(page.controls.read()[0]?.conflict).toBe("");
  });

  it("should open the reason on disagreeing and answer nothing", () => {
    const page = openThree();
    page.disagree.click();

    // the board's own answers are not named here, or they would read as given
    expect(page.note.textContent).toBe("C1 and S2 and K3 stay open.");

    expect(page.reason.hidden).toBe(false);
    expect(page.held).toStrictEqual({ C1: "", S2: "", K3: "" });
  });

  it("should keep the reason through a change of mind", () => {
    const page = openThree();
    page.disagree.click();
    page.reason.value = "Batch jobs differ.";
    page.reason.dispatch("input");
    page.agree.click();
    page.disagree.click();

    expect(page.stances.p).toStrictEqual({
      stance: "disagree", reason: "Batch jobs differ.", filled: [],
    });
    expect(page.held.S2).toBe("");
  });

  it("should keep a reason out of the reply once the reader takes no side", () => {
    const page = openThree();
    page.disagree.click();
    page.reason.value = "Batch jobs differ.";
    page.reason.dispatch("input");
    page.disagree.click();

    // kept, so pressing Disagree again brings it back
    expect(page.stances.p).toStrictEqual({ stance: "", reason: "Batch jobs differ.", filled: [] });
    expect(page.reason.hidden).toBe(true);
  });

  it("should record no side for a reason typed before one is taken", () => {
    const page = openThree();
    page.reason.dispatch("input");

    expect(page.stances).toStrictEqual({});
  });

  it("should forget an answer it filled in on a question the board no longer asks", () => {
    const page = openThree();
    page.stances.p = { stance: "agree", reason: "", filled: ["GONE", "S2"] };
    page.held.S2 = BOARD;

    page.agree.click();

    expect(page.held.S2).toBe("");
    expect(page.stances).toStrictEqual({});
  });

  it("should leave nothing open to name once every question is answered", () => {
    const page = openThree();
    for (const id of ["C1", "S2", "K3"]) page.answer(id);

    page.disagree.click();

    expect(page.note.textContent).toBe("");
  });

  it("should count the answers once naming them would run on", () => {
    const page = open(["S1", "S2", "S3", "S4"].map((id) => ({ id, follows: true })));

    expect(page.agree.textContent).toBe("Agree, and accept 4 answers");
  });

  it("should read the principle for the reply, then what no principle covers", () => {
    const page = openThree();
    page.disagree.click();

    expect(page.controls.read()).toStrictEqual([
      { section: "p", title: "Fail in sight", number: 1, stance: "disagree", reason: "", conflict: "" },
      { section: "rest", title: "Not covered by a principle: The rest", number: undefined, stance: "", reason: "", conflict: "" },
    ]);
  });
});
