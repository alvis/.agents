import { describe, expect, it, vi } from "vitest";

import { PillElement, presentAs, StubElement } from "../../dom-support.ts";
import { installNotes } from "./notes.ts";
import { emptyState } from "./store.ts";

import type { NoteRequest, NoteResult } from "./note-dialog.ts";
import type { NotesHost } from "./notes.ts";
import type { Passages } from "./passage-dom.ts";

/** one section, with the controls the feature wires. */
interface Section {
  /** the section element */
  root: StubElement;
  /** a passage a reader can select inside */
  passage: StubElement;
  /** the control that adds a note */
  trigger: StubElement;
  /** the number the control shows */
  tally: StubElement;
  /** the section's own note list */
  list: StubElement;
}

/** a page the notes are wired over, and the handles a test drives it through. */
interface Page {
  /** adds a section to the page */
  section: (id: string, label: string) => Section;
  /** reports a selection exactly as given, without telling the page it moved */
  report: (selection: unknown) => void;
  /** reports a selection inside a passage, and lets the watcher read it */
  selectPassage: (quote: string, inside: StubElement) => void;
  /** takes the selection away, and lets the watcher read that */
  deselect: () => void;
}

/**
 * opens a page with no section on it and nothing selected
 * @param confirms what the reader answers when asked to confirm
 * @returns the page
 */
function openPage(confirms = true): Page {
  const page = new StubElement("body");
  const watching: ((event: unknown) => void)[] = [];
  const deferred: (() => void)[] = [];
  let picked: unknown = null;
  vi.stubGlobal(
    "Node",
    class {
      static readonly ELEMENT_NODE = 1;
    },
  );
  vi.stubGlobal("document", {
    createElement: (tag: string) =>
      tag === "button" ? new PillElement() : new StubElement(tag),
    body: { append: () => undefined },
    documentElement: { clientWidth: 1440 },
    createRange: () => ({ selectNodeContents: () => undefined }),
    querySelectorAll: (selector: string) => page.querySelectorAll(selector),
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === "selectionchange") watching.push(handler);
    },
  });
  vi.stubGlobal("window", {
    getSelection: () => picked,
    setTimeout: (run: () => void) => deferred.push(run),
    confirm: () => confirms,
    scrollX: 0,
    scrollY: 0,
  });
  const report = (selection: unknown): void => {
    picked = selection;
  };
  const settle = (selection: unknown): void => {
    report(selection);
    watching.forEach((handler) => handler({}));
    // the watcher defers its read by a zero timer
    deferred.splice(0).forEach((run) => run());
  };

  return {
    report,
    section: (id, label) => {
      const made = drawSection(id, label);
      page.append(made.root);

      return made;
    },
    selectPassage: (quote, inside) => {
      const live = {
        commonAncestorContainer: inside,
        startContainer: inside,
        endContainer: inside,
        getBoundingClientRect: () => ({ left: 10, bottom: 20 }),
      };
      settle({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => quote,
        getRangeAt: () => ({ ...live, cloneRange: () => live }),
      });
    },
    deselect: () => settle(null),
  };
}

/**
 * builds one section as the renderer emits it
 * @param id the section's id
 * @param label the section's label
 * @returns the section's parts
 */
function drawSection(id: string, label: string): Section {
  const passage = new StubElement("p");
  const tally = new StubElement("span", { "data-note-tally": "" });
  const trigger = new StubElement("button", { "data-note-add": "" }, [tally]);
  const list = new StubElement("ul", { "data-note-list": "" });
  const root = new StubElement(
    "section",
    { "data-section": "", "data-section-id": id, "data-section-label": label },
    [passage, trigger, list],
  );

  return { root, passage, trigger, tally, list };
}

/** the wired page, and the handles a test drives it through. */
interface Wired {
  /** the state the feature reads and writes */
  host: NotesHost;
  /** every request the editor was opened with */
  asked: NoteRequest[];
  /** what the editor answers next */
  answer: (result: NoteResult | null) => void;
  /** the drawer list */
  panel: StubElement;
  /** the drawer's count */
  count: StubElement;
  /** the control that drops every note */
  clear: StubElement;
  /** how many times the state was persisted */
  saves: () => number;
  /** each section's excerpts, as the last mark paint drew them */
  painted: Map<string, string[]>;
  /** every excerpt the page was asked to reveal */
  revealed: string[];
}

/**
 * wires the notes feature over whatever sections were built
 * @param state what the reader already holds
 * @returns the host and the handles to drive it
 */
function wire(state = emptyState()): Wired {
  const panel = new StubElement("ul", { "data-note-panel": "" });
  const count = new StubElement("span", { "data-note-count": "" });
  const clear = new StubElement("button", { "data-note-clear": "" });
  const asked: NoteRequest[] = [];
  let saved = 0;
  let next: NoteResult | null = null;
  const painted = new Map<string, string[]>();
  const revealed: string[] = [];
  const passages: Passages = {
    anchor: () => ({ start: 3, end: 12 }),
    paint: (root, excerpts) => {
      painted.set(root.dataset.sectionId ?? "", excerpts.map(({ id }) => id));
    },
    reveal: (_, excerptId) => {
      revealed.push(excerptId);
    },
  };

  const host: NotesHost = {
    passages,
    state,
    save: () => {
      saved += 1;
    },
    ask: (request: NoteRequest) => {
      asked.push(request);

      return Promise.resolve(next);
    },
    panel: presentAs(panel),
    count: presentAs(count),
    clear: presentAs(clear),
  };

  installNotes(host);

  return {
    host,
    asked,
    answer: (result) => {
      next = result;
    },
    panel,
    count,
    clear,
    saves: () => saved,
    painted,
    revealed,
  };
}

/**
 * lets the editor's promise resolve and the repaint that follows run
 */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/**
 * reads every text an element draws
 * @param held the element to read
 * @returns the texts, in document order
 */
function texts(held: StubElement): string[] {
  return [
    ...(held.textContent ? [held.textContent] : []),
    ...held.children.flatMap(texts),
  ];
}

describe("fn:installNotes", () => {
  it("should report an empty board as holding no notes", () => {
    const { section } = openPage();
    section("risks", "Risks");

    const { count, clear } = wire();

    expect(count.textContent).toBe("0 notes");
    expect(clear.hidden).toBe(true);
  });

  it("should count one note in the singular, and offer to clear it", () => {
    const { section } = openPage();
    section("risks", "Risks");

    const { count, clear } = wire({ ...emptyState(), annotations: { risks: "watch" } });

    expect(count.textContent).toBe("1 note");
    expect(clear.hidden).toBe(false);
  });

  it("should tally each section's own notes on its control", () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const intro = section("intro", "Intro");

    wire({
      ...emptyState(),
      annotations: { risks: "watch" },
      excerpts: { risks: [{ id: "e1", quote: "a passage", note: "why" }] },
    });

    expect(risks.tally.textContent).toBe("2");
    expect(intro.tally.textContent).toBe("");
  });

  it("should draw a section's notes in the section itself", () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");

    wire({ ...emptyState(), annotations: { risks: "watch" } });

    expect(texts(risks.list)).toContain("watch");
  });

  it("should collect every section's notes into the drawer", () => {
    const { section } = openPage();
    section("risks", "Risks");
    section("intro", "Intro");

    const { panel } = wire({
      ...emptyState(),
      annotations: { risks: "watch", intro: "read" },
    });

    expect(texts(panel)).toContain("watch");
    expect(texts(panel)).toContain("read");
    expect(texts(panel)).toContain("Risks");
  });

  it("should persist whatever the last change left", () => {
    const { section } = openPage();
    section("risks", "Risks");

    expect(wire().saves()).toBe(1);
  });

  it("should open a whole-section note when nothing is selected", async () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const { asked, answer, host } = wire();
    answer({ note: "watch", removed: false });

    risks.trigger.dispatch("click");
    await flush();

    expect(asked[0]).toMatchObject({ title: "Note on Risks", quote: null });
    expect(host.state.annotations.risks).toBe("watch");
  });

  it("should change nothing when the reader abandons the editor", async () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const { host } = wire({ ...emptyState(), annotations: { risks: "watch" } });

    risks.trigger.dispatch("click");
    await flush();

    expect(host.state.annotations.risks).toBe("watch");
  });

  it("should clear a section note the reader removed", async () => {
    // the key goes with the note: an empty annotation left behind is a row
    // the reader can see the shape of but has nothing to press
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const { answer, host } = wire({ ...emptyState(), annotations: { risks: "watch" } });
    answer({ note: "watch", removed: true });

    risks.trigger.dispatch("click");
    await flush();

    expect(host.state.annotations).toStrictEqual({});
  });

  it("should hold the selection against the press that collapses it", () => {
    // preventDefault on mousedown is what keeps a pointer selection alive long
    // enough for the click to read it
    const { section } = openPage();
    const risks = section("risks", "Risks");
    wire();
    let prevented = false;

    risks.trigger.dispatch("mousedown", { preventDefault: () => (prevented = true) });

    expect(prevented).toBe(true);
  });

  it("should use the quote armed at pointerdown when the selection is already gone", async () => {
    // on touch the collapse can have happened by the time the press lands, so
    // the control would open a whole-section note over the passage the reader
    // had selected
    const { section, selectPassage, deselect } = openPage();
    const risks = section("risks", "Risks");
    const { asked, answer } = wire();
    answer({ note: "why", removed: false });
    selectPassage("a passage", risks.passage);

    risks.trigger.dispatch("pointerdown");
    deselect();
    risks.trigger.dispatch("click");
    await flush();

    expect(asked[0]).toMatchObject({ quote: "a passage" });
  });

  it.each(["pointerleave", "pointercancel"])(
    "should drop the armed quote when the press %ss the control",
    async (name) => {
      // a press that leaves the button never becomes a click, and the quote it
      // armed must not survive to be used by a later one
      const { section, selectPassage, deselect } = openPage();
      const risks = section("risks", "Risks");
      const { asked, answer } = wire();
      answer({ note: "watch", removed: false });
      selectPassage("a passage", risks.passage);

      risks.trigger.dispatch("pointerdown");
      risks.trigger.dispatch(name);
      deselect();
      risks.trigger.dispatch("click");
      await flush();

      expect(asked[0]).toMatchObject({ quote: null });
    },
  );

  it("should ignore a passage selected in another section", async () => {
    const { section, selectPassage } = openPage();
    const risks = section("risks", "Risks");
    const intro = section("intro", "Intro");
    const { asked, answer } = wire();
    answer({ note: "watch", removed: false });
    selectPassage("a passage", risks.passage);

    intro.trigger.dispatch("pointerdown");
    intro.trigger.dispatch("click");
    await flush();

    expect(asked[0]).toMatchObject({ title: "Note on Intro", quote: null });
  });

  it("should edit the note a drawer row names", async () => {
    const { section } = openPage();
    section("risks", "Risks");
    const { panel, asked, answer } = wire({
      ...emptyState(),
      excerpts: { risks: [{ id: "e1", quote: "a passage", note: "why" }] },
    });
    answer({ note: "revised", removed: false });
    const edit = panel.querySelector("[data-note-edit]")!;

    panel.dispatch("click", { target: edit });
    await flush();

    expect(asked[0]).toMatchObject({ note: "why", removable: true });
  });

  it("should remove just the excerpt a row names", async () => {
    const { section } = openPage();
    section("risks", "Risks");
    const { panel, host } = wire({
      ...emptyState(),
      annotations: { risks: "watch" },
      excerpts: { risks: [{ id: "e1", quote: "a passage", note: "why" }] },
    });
    const drop = panel.querySelectorAll("[data-note-drop]")[1]!;

    panel.dispatch("click", { target: drop });
    await flush();

    expect(host.state.excerpts.risks).toBeUndefined();
    expect(host.state.annotations.risks).toBe("watch");
  });

  it("should clear the section note a whole-section row names", async () => {
    const { section } = openPage();
    section("risks", "Risks");
    const { panel, host } = wire({ ...emptyState(), annotations: { risks: "watch" } });
    const drop = panel.querySelector("[data-note-drop]")!;

    panel.dispatch("click", { target: drop });
    await flush();

    expect(host.state.annotations).toStrictEqual({});
  });

  it("should ignore a press on the list that hit no control", () => {
    const { section } = openPage();
    section("risks", "Risks");
    const { panel, host } = wire({ ...emptyState(), annotations: { risks: "watch" } });

    panel.dispatch("click", { target: panel });

    expect(host.state.annotations.risks).toBe("watch");
  });

  it("should ask before dropping every note", () => {
    // destructive and not undoable
    const { section } = openPage(false);
    section("risks", "Risks");
    const { clear, host } = wire({ ...emptyState(), annotations: { risks: "watch" } });

    clear.dispatch("click");

    expect(host.state.annotations.risks).toBe("watch");
  });

  it("should drop every note once the reader confirms", () => {
    const { section } = openPage();
    section("risks", "Risks");
    const { clear, count, host } = wire({
      ...emptyState(),
      annotations: { risks: "watch" },
      excerpts: { risks: [{ id: "e1", quote: "a passage", note: "why" }] },
    });

    clear.dispatch("click");

    expect(host.state.annotations).toStrictEqual({});
    expect(host.state.excerpts).toStrictEqual({});
    expect(count.textContent).toBe("0 notes");
  });
});

describe("a marked passage", () => {
  /** one saved selection note on the risks section */
  const held = () => ({
    ...emptyState(),
    excerpts: { risks: [{ id: "e1", quote: "a passage", note: "why" }] },
  });

  it("should reopen a selection note from its marked passage, prefilled and removable", async () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const mark = new StubElement("mark", { "data-note-mark": "e1" });
    risks.passage.append(mark);
    const { asked } = wire(held());

    risks.root.dispatch("click", { target: mark });
    await flush();

    expect(asked).toStrictEqual([
      { title: "Note on Risks", quote: "a passage", note: "why", removable: true },
    ]);
  });

  it("should mark every saved passage as the board loads", () => {
    const { section } = openPage();
    section("risks", "Risks");

    const { painted } = wire(held());

    expect(painted.get("risks")).toStrictEqual(["e1"]);
  });

  it("should reopen a note marked in a card's name without folding the card away", async () => {
    const mark = new StubElement("mark", { "data-note-mark": "e1" });
    const risks = openPage().section("risks", "Risks");
    risks.root.append(new StubElement("summary", {}, [mark]));
    const { asked } = wire({ ...emptyState(), excerpts: { risks: [{ id: "e1", quote: "Store", note: "Which one?" }] } });
    let isFolding = true;

    risks.root.dispatch("click", { target: mark, preventDefault: () => (isFolding = false) });
    await flush();

    expect(asked).toMatchObject([{ note: "Which one?" }]);
    expect(isFolding).toBe(false);
  });

  it("should reopen a marked passage from the keyboard", async () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const mark = new StubElement("mark", { "data-note-mark": "e1" });
    risks.passage.append(mark);
    const { asked } = wire(held());

    risks.root.dispatch("keydown", { target: mark, key: "Enter", preventDefault: () => undefined });
    await flush();

    expect(asked[0]).toMatchObject({ note: "why", removable: true });
  });

  it("should not reopen a note while the reader is selecting across its mark", async () => {
    // a drag that starts and ends on the mark raises a click too, and opening
    // the editor then would take the selection the reader is making
    const { section, report } = openPage();
    const risks = section("risks", "Risks");
    const mark = new StubElement("mark", { "data-note-mark": "e1" });
    risks.passage.append(mark);
    const { asked } = wire(held());
    report({ isCollapsed: false, rangeCount: 1, toString: () => "pass" });

    risks.root.dispatch("click", { target: mark });
    await flush();

    expect(asked).toHaveLength(0);
  });

  it.each([
    ["hold", "an open card", "a drag", { isOpen: true, detail: 1 }],
    ["hold", "a shut card", "a drag", { isOpen: false, detail: 1 }],
    ["hold", "an open card", "a double press", { isOpen: true, detail: 2 }],
    ["unfold", "a shut card", "a double press", { isOpen: false, detail: 2 }],
    ["fold", "an open card", "a key", { isOpen: true, detail: 0 }],
  ])("should %s %s whose name is selected, on %s", (outcome, _card, _press, { isOpen, detail }) => {
    const page = openPage();
    const risks = page.section("risks", "Risks");
    const name = new StubElement("span");
    const card = new StubElement("details", {}, [new StubElement("summary", {}, [name])]);
    card.open = isOpen;
    risks.root.append(card);
    wire();
    page.report({ isCollapsed: false, anchorNode: name });
    let isHeld = false;

    risks.root.dispatch("click", { target: name, detail, preventDefault: () => (isHeld = true) });

    expect(isHeld).toBe(outcome === "hold");
  });

  it("should fold a card pressed while words elsewhere are selected", () => {
    const page = openPage();
    const risks = page.section("risks", "Risks");
    const name = new StubElement("span");
    risks.root.append(new StubElement("details", {}, [new StubElement("summary", {}, [name])]));
    wire();
    page.report({ isCollapsed: false, anchorNode: risks.passage });
    let isHeld = false;

    risks.root.dispatch("click", { target: name, detail: 1, preventDefault: () => (isHeld = true) });

    expect(isHeld).toBe(false);
  });

  it("should remove a selection note reopened from its passage and unmark it", async () => {
    const { section } = openPage();
    const risks = section("risks", "Risks");
    const mark = new StubElement("mark", { "data-note-mark": "e1" });
    risks.passage.append(mark);
    const { answer, host, painted } = wire(held());
    answer({ note: "why", removed: true });

    risks.root.dispatch("click", { target: mark });
    await flush();

    expect(host.state.excerpts).toStrictEqual({});
    expect(painted.get("risks")).toStrictEqual([]);
  });

  it("should reopen a note, and reveal its passage, from anywhere on its row", async () => {
    const { section } = openPage();
    section("risks", "Risks");
    const { panel, asked, revealed } = wire(held());
    const quote = panel.querySelector(".note-quote-text")!;

    panel.dispatch("click", { target: quote });
    await flush();

    expect(asked[0]).toMatchObject({ quote: "a passage", note: "why", removable: true });
    expect(revealed).toStrictEqual(["e1"]);
  });

  it("should note a whole question from the button at its foot, then reopen that note", async () => {
    const words = new StubElement("span", { "data-ask-words": "" });
    words.textContent = "Which store\n  keeps the key?";
    const button = new StubElement("button", { "data-ask-note": "" });
    button.hidden = true;
    const { root } = openPage().section("risks", "Risks");
    root.append(
      new StubElement(
        "fieldset",
        { "data-question": "", "data-question-ref": "C1", "data-question-label": "Store" },
        [words, button],
      ),
    );
    const { host, asked, answer } = wire();
    expect(button.hidden).toBe(false);

    answer({ note: "Ask the owner.", removed: false });
    button.click();
    await flush();

    expect(host.state.excerpts.risks).toMatchObject([
      { quote: "Which store keeps the key?", note: "Ask the owner.", card: { ref: "C1", label: "Store" } },
    ]);

    button.click();
    await flush();

    // one note, opened again, rather than a second beside it
    expect(asked.at(-1)).toMatchObject({ note: "Ask the owner.", removable: true });
    expect(host.state.excerpts.risks).toHaveLength(1);
  });

  it("should save where the passage sits and the card that holds it", async () => {
    const { section, selectPassage } = openPage();
    const risks = section("risks", "Risks");
    const field = new StubElement(
      "fieldset",
      { "data-question": "", "data-question-ref": "P04", "data-question-label": "Step order" },
      [],
    );
    risks.passage.append(field);
    const inner = new StubElement("p");
    field.append(inner);
    const { answer, host, painted } = wire();
    answer({ note: "why", removed: false });
    selectPassage("a passage", inner);

    risks.trigger.dispatch("click");
    await flush();

    expect(host.state.excerpts.risks).toMatchObject([
      { quote: "a passage", note: "why", at: { start: 3, end: 12 }, card: { ref: "P04", label: "Step order" } },
    ]);
    expect(painted.get("risks")).toHaveLength(1);
  });
});
