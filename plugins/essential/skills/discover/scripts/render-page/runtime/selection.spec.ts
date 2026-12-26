import { describe, expect, it, vi } from "vitest";

import { PillElement, presentAs, StubElement } from "../../dom-support.ts";
import {
  installSelection,
  isInDialog,
  isTyping,
  placePill,
  readSelection,
} from "./selection.ts";

import type { Picked } from "./selection.ts";

/** a page the reader can select on, and the handles a test drives it through. */
interface Page {
  /** the pill the run creates */
  pill: PillElement;
  /** reports a selection of some text inside a node, as the browser would */
  select: (quote: string, node: unknown) => void;
  /** reports a selection exactly as given */
  report: (selection: unknown) => void;
  /** says the selection moved, leaving whatever that deferred still pending */
  move: () => void;
  /** says the selection moved, and runs what that deferred, as the zero timer does */
  settle: () => void;
  /** sends the document a keystroke, with whatever else the event carries */
  press: (key: string, event?: Record<string, unknown>) => void;
}

/**
 * opens a page with nothing selected
 * @param layout how the page is laid out
 * @param layout.clientWidth how wide the viewport is
 * @param layout.scrollX how far the page is scrolled sideways
 * @param layout.scrollY how far the page is scrolled down
 * @returns the page
 */
function openPage({ clientWidth = 400, scrollX = 0, scrollY = 0 } = {}): Page {
  const pill = new PillElement();
  const listening: Record<string, ((event: unknown) => void)[]> = {};
  const deferred: (() => void)[] = [];
  let picked: unknown = null;
  vi.stubGlobal(
    "Node",
    class {
      static readonly ELEMENT_NODE = 1;
    },
  );
  vi.stubGlobal("document", {
    createElement: () => pill,
    body: { append: () => undefined },
    documentElement: { clientWidth },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      (listening[type] ??= []).push(handler);
    },
  });
  vi.stubGlobal("window", {
    getSelection: () => picked,
    setTimeout: (run: () => void) => deferred.push(run),
    scrollX,
    scrollY,
  });
  const report = (selection: unknown): void => {
    picked = selection;
  };
  const move = (): void => listening.selectionchange?.forEach((handler) => handler({}));

  return {
    pill,
    report,
    move,
    select: (quote, node) => {
      const live = {
        commonAncestorContainer: node,
        startContainer: node,
        endContainer: node,
        getBoundingClientRect: () => ({ left: 100, bottom: 200 }),
      };
      report({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => quote,
        getRangeAt: () => ({ ...live, cloneRange: () => ({ ...live, copied: true }) }),
      });
    },
    settle: () => {
      move();
      deferred.splice(0).forEach((run) => run());
    },
    press: (key, event = {}) =>
      listening.keydown?.forEach((handler) =>
        handler({ key, target: null, preventDefault: () => undefined, ...event }),
      ),
  };
}

/**
 * builds a passage inside a section the runtime can name
 * @param id the section's id
 * @returns the passage element, already inside its section
 */
function passage(id = "intro"): StubElement {
  const held = new StubElement("p");
  new StubElement("section", { "data-section": "", "data-section-id": id }, [
    held,
  ]);

  return held;
}

describe("fn:isTyping", () => {
  it.each(["input", "textarea", "select"])(
    "should stand a shortcut aside inside a %s",
    (tag) => {
      expect(isTyping(presentAs(new StubElement(tag)))).toBe(true);
    },
  );

  it("should stand aside where the reader edits the element itself", () => {
    const held = new StubElement("div");
    held.isContentEditable = true;

    expect(isTyping(presentAs(held))).toBe(true);
  });

  it("should let a shortcut through on an ordinary element", () => {
    expect(isTyping(presentAs(new StubElement("p")))).toBe(false);
  });

  it("should let a shortcut through where the target has no tag at all", () => {
    // the guard reads the tag rather than testing `instanceof`, because the
    // constructor is a global a framed document does not carry; a guard that
    // threw here would let every shortcut fire mid-word instead
    expect(isTyping({} as EventTarget)).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});

describe("fn:isInDialog", () => {
  it("should hold inside a dialog that is open", () => {
    // a modal traps focus but not keystrokes, so a document shortcut would
    // otherwise answer a board the reader cannot currently see
    const field = new StubElement("p");
    new StubElement("dialog", { open: "" }, [field]);

    expect(isInDialog(presentAs(field))).toBe(true);
  });

  it("should not hold inside a dialog that is closed", () => {
    const field = new StubElement("p");
    new StubElement("dialog", {}, [field]);

    expect(isInDialog(presentAs(field))).toBe(false);
  });

  it("should not hold where the target cannot be walked up from", () => {
    expect(isInDialog({} as EventTarget)).toBe(false);
    expect(isInDialog(null)).toBe(false);
  });
});

describe("fn:readSelection", () => {
  it("should read the passage, its section and a copy of its range", () => {
    // the live range follows the selection, so only a copy stays put when the
    // selection collapses
    const { select } = openPage();
    select("a quote", passage("risks"));

    const read = readSelection();

    expect(read).toMatchObject({
      sectionId: "risks",
      quote: "a quote",
      range: { copied: true },
    });
    expect(read?.card).toBeUndefined();
  });

  it("should resolve the section from a text node's parent", () => {
    // a selection inside one paragraph has a text node as its common
    // ancestor, which is the ordinary case rather than the exception
    const { select } = openPage();
    select("a quote", { nodeType: 3, parentElement: passage("risks") });

    expect(readSelection()?.sectionId).toBe("risks");
  });

  it("should collapse the whitespace the reader dragged across", () => {
    const { select } = openPage();
    select("a  \n  quote", passage());

    expect(readSelection()?.quote).toBe("a quote");
  });

  it("should refuse a selection that is only whitespace", () => {
    const { select } = openPage();
    select("   \n ", passage());

    expect(readSelection()).toBeNull();
  });

  it.each([
    ["nothing is selected", null],
    ["the selection is empty", { isCollapsed: true, rangeCount: 1 }],
    ["the selection has no range", { isCollapsed: false, rangeCount: 0 }],
  ])("should refuse where %s", (_, reported) => {
    const { report } = openPage();
    report(reported);

    expect(readSelection()).toBeNull();
  });

  it("should refuse a selection the reader is editing rather than reading", () => {
    // selecting inside the note dialog is how a reader revises what they
    // wrote; offering to note it would nest a note in a note
    const { select } = openPage();
    const field = passage();
    field.parent!.attributes["data-note-dialog"] = "";

    select("a quote", field);

    expect(readSelection()).toBeNull();
  });

  it("should refuse a selection outside any section", () => {
    const { select } = openPage();
    select("a quote", new StubElement("p"));

    expect(readSelection()).toBeNull();
  });

  it("should keep a selection that runs out of its section, cut at the section's end", () => {
    // a triple-click on a table cell, or on the last line of a code block,
    // ends the range in whatever follows the section: the passage is still
    // the reader's, and refusing it is what left those blocks un-notable
    const { report } = openPage();
    const body = new StubElement("div", { "data-section-body": "" });
    const cell = new StubElement("td");
    body.append(cell);
    new StubElement("section", { "data-section": "", "data-section-id": "diffs" }, [body]);
    const next = new StubElement("p");
    new StubElement("section", { "data-section": "", "data-section-id": "code" }, [next]);
    const cut: unknown[] = [];
    report({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => "five times\nCode",
      getRangeAt: () => ({
        commonAncestorContainer: new StubElement("main"),
        startContainer: cell,
        endContainer: next,
        getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
        cloneRange: () => ({
          setEnd: (node: unknown, offset: number) => cut.push(node, offset),
          toString: () => "five times",
          getBoundingClientRect: () => ({ left: 0, bottom: 0 }),
        }),
      }),
    });

    expect(readSelection()).toMatchObject({ sectionId: "diffs", quote: "five times" });
    expect(cut).toStrictEqual([body, 1]);
  });

  it("should name the question the passage sits in", () => {
    const { select } = openPage();
    const held = new StubElement("p");
    const card = new StubElement(
      "fieldset",
      { "data-question": "", "data-question-ref": "P04", "data-question-label": "Step order" },
      [held],
    );
    new StubElement("section", { "data-section": "", "data-section-id": "plan" }, [card]);
    select("a quote", held);

    expect(readSelection()?.card).toStrictEqual({ ref: "P04", label: "Step order" });
  });

  it("should name the question whose own name is selected", () => {
    // the name sits in the card's row, outside the question that carries its ref
    const held = new StubElement("span");
    const card = new StubElement("details", { "data-ask": "boundary" }, [
      new StubElement("summary", {}, [held]),
      new StubElement("fieldset", {
        "data-question": "", "data-question-ref": "C1", "data-question-label": "Execution boundary",
      }),
    ]);
    new StubElement("section", { "data-section": "", "data-section-id": "plan" }, [card]);
    openPage().select("Execution boundary", held);

    expect(readSelection()?.card).toStrictEqual({ ref: "C1", label: "Execution boundary" });
  });

  it("should name a card that carries a label but no ref", () => {
    const { select } = openPage();
    const held = new StubElement("p");
    const card = new StubElement("li", { "data-card": "", "data-card-label": "Retry storm" }, [held]);
    new StubElement("section", { "data-section": "", "data-section-id": "risks" }, [card]);
    select("a quote", held);

    expect(readSelection()?.card).toStrictEqual({ label: "Retry storm" });
  });
});

describe("fn:placePill", () => {
  it("should measure the pill unhidden, and hold it clear of the right edge", () => {
    // `offsetWidth` is zero while hidden, so a selection near the right edge
    // would push the pill off-screen and scroll the whole document sideways
    const { pill } = openPage();
    pill.hidden = true;

    placePill(presentAs(pill), { left: 380, bottom: 200 } as DOMRect);

    expect(pill.hidden).toBe(false);
    expect(pill.style.left).toBe("272px");
  });

  it("should hold the pill clear of the left edge", () => {
    const { pill } = openPage();

    placePill(presentAs(pill), { left: -50, bottom: 200 } as DOMRect);

    expect(pill.style.left).toBe("8px");
  });

  it("should keep the margin where the pill cannot fit at all", () => {
    const { pill } = openPage({ clientWidth: 40 });

    placePill(presentAs(pill), { left: 30, bottom: 200 } as DOMRect);

    expect(pill.style.left).toBe("8px");
  });

  it("should place the pill in document coordinates, not viewport ones", () => {
    const { pill } = openPage({ scrollX: 15, scrollY: 500 });

    placePill(presentAs(pill), { left: 100, bottom: 200 } as DOMRect);

    expect(pill.style.top).toBe("708px");
    expect(pill.style.left).toBe("115px");
  });
});

describe("fn:installSelection", () => {
  /**
   * opens a page with the watcher installed, and collects what it offers to note
   * @returns the page, the passages noted and the reader for the pending one
   */
  function watch(): Page & { noted: Picked[]; pending: () => Picked | null } {
    const page = openPage();
    const noted: Picked[] = [];

    return { ...page, noted, pending: installSelection((found) => noted.push(found)) };
  }

  it("should offer the pill, and report the passage, once one is selected", () => {
    // the section controls read the passage, so a press on one notes the
    // selection rather than the whole section
    const { pending, pill, select, settle } = watch();
    select("a quote", passage("risks"));

    settle();

    expect(pill.hidden).toBe(false);
    expect(pending()).toMatchObject({ sectionId: "risks" });
  });

  it("should withdraw the offer when the selection goes", () => {
    const { pill, report, select, settle } = watch();
    select("a quote", passage());
    settle();
    report(null);

    settle();

    expect(pill.hidden).toBe(true);
  });

  it("should defer the read so the selection has settled", () => {
    // by a timer rather than a frame: a frame callback is not delivered in the
    // automation this project verifies with (R-37)
    const { pill, select, move } = watch();
    select("a quote", passage());

    move();

    expect(pill.hidden).toBe(true);
  });

  it("should hold the selection against the press that collapses it", () => {
    // pressing a button collapses the selection before the click arrives,
    // which would take the quote with it
    const { pill } = watch();
    let prevented = false;

    pill.dispatch("mousedown", { preventDefault: () => (prevented = true) });

    expect(prevented).toBe(true);
  });

  it("should note the selected passage when the pill is pressed", () => {
    const { noted, pill, select, settle } = watch();
    select("a quote", passage("risks"));
    settle();

    pill.dispatch("click");

    expect(noted).toMatchObject([{ sectionId: "risks", quote: "a quote" }]);
  });

  it("should do nothing when the pill is pressed with nothing selected", () => {
    const { noted, pill } = watch();

    pill.dispatch("click");

    expect(noted).toStrictEqual([]);
  });

  it.each(["n", "N"])("should note the passage on %s, and take the key back from the browser", (key) => {
    const { noted, select, settle, press } = watch();
    select("a quote", passage());
    settle();
    let prevented = false;

    press(key, { preventDefault: () => (prevented = true) });

    expect(noted).toHaveLength(1);
    expect(prevented).toBe(true);
  });

  it.each(["metaKey", "ctrlKey", "altKey"])(
    "should leave %s+n to the browser",
    (modifier) => {
      const { noted, select, settle, press } = watch();
      select("a quote", passage());
      settle();

      press("n", { [modifier]: true });

      expect(noted).toStrictEqual([]);
    },
  );

  it("should ignore the key while the reader is typing", () => {
    const { noted, select, settle, press } = watch();
    select("a quote", passage());
    settle();

    press("n", { target: new StubElement("textarea") });

    expect(noted).toStrictEqual([]);
  });

  it("should ignore the key inside an open dialog", () => {
    const { noted, select, settle, press } = watch();
    select("a quote", passage());
    settle();
    const field = new StubElement("p");
    new StubElement("dialog", { open: "" }, [field]);

    press("n", { target: field });

    expect(noted).toStrictEqual([]);
  });

  it("should ignore the key with nothing selected", () => {
    const { noted, press } = watch();

    press("n");

    expect(noted).toStrictEqual([]);
  });
});
