import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installJumps, isFolded, reveal } from "./fold.ts";

/**
 * puts a question inside the given number of closed disclosures
 * @param depth how many disclosures hold it
 * @returns the question and the disclosures, innermost first
 */
function folded(depth: number): { field: StubElement; folds: StubElement[] } {
  const field = new StubElement("fieldset", { "data-question": "" });
  const folds: StubElement[] = [];
  let held = field;
  for (let level = 0; level < depth; level += 1) {
    held = new StubElement("details", {}, [held]);
    folds.push(held);
  }

  return { field, folds };
}

/** one jump, as the installer reports it to its caller. */
interface Jump {
  target: unknown;
  link: unknown;
}

/** a page with the jumps installed over it. */
interface Page {
  /** every jump the caller was told of, in order */
  seen: Jump[];
  /** clicks an element the way the document would see it, with any modifier the click carried */
  click: (target: StubElement, modifiers?: Record<string, boolean>) => void;
  /** moves the address bar to a fragment, as back and forward do */
  arrive: (hash: string) => void;
}

/**
 * installs the jumps on a page holding one question, `qs-q1`
 * @param field the question
 * @param hash the fragment the page loads at
 * @returns the page
 */
function installed(field: StubElement, hash = ""): Page {
  const clicks: ((event: unknown) => void)[] = [];
  const arrivals: (() => void)[] = [];
  const location = { hash };
  vi.stubGlobal("location", location);
  vi.stubGlobal("document", {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === "click") clicks.push(handler);
    },
    getElementById: (id: string) => (id === "qs-q1" ? field : null),
  });
  vi.stubGlobal("window", {
    addEventListener: (type: string, handler: () => void) => {
      if (type === "hashchange") arrivals.push(handler);
    },
  });
  const seen: Jump[] = [];
  installJumps((target, link) => seen.push({ target, link }));

  return {
    seen,
    click: (target, modifiers = {}) =>
      clicks.forEach((handler) => handler({ target, ...modifiers })),
    arrive: (next) => {
      location.hash = next;
      arrivals.forEach((handler) => handler());
    },
  };
}

/**
 * installs the jumps over a question inside one closed disclosure
 * @param hash the fragment the page loads at
 * @returns the page, the question and its disclosure
 */
function wired(hash = ""): Page & { field: StubElement; fold: StubElement } {
  const { field, folds } = folded(1);

  return { ...installed(field, hash), field, fold: folds[0]! };
}

describe("fn:isFolded", () => {
  it("should say a question is folded while any disclosure around it is closed", () => {
    const { field, folds } = folded(2);
    folds[0]!.open = true;

    expect(isFolded(presentAs(field))).toBe(true);
  });

  it("should say a question inside only open disclosures is not", () => {
    const { field, folds } = folded(2);
    for (const fold of folds) fold.open = true;

    expect(isFolded(presentAs(field))).toBe(false);
  });
});

describe("fn:reveal", () => {
  it("should open every disclosure around an element", () => {
    const { field, folds } = folded(3);

    reveal(presentAs(field));

    expect(folds.map((fold) => fold.open)).toEqual([true, true, true]);
    expect(isFolded(presentAs(field))).toBe(false);
  });
});

describe("fn:installJumps", () => {
  it("should open the fold when the pointer lands on something inside the link", () => {
    const { fold, click } = wired();
    const label = new StubElement("span");
    new StubElement("a", { href: "#qs-q1", class: "q-chip" }, [label]);

    click(label);

    expect(fold.open).toBe(true);
  });

  it("should tell the caller which question and which link", () => {
    const { field, seen, click } = wired();
    const link = new StubElement("a", { href: "#qs-q1" });

    click(link);

    expect(seen).toEqual([{ target: field, link }]);
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "defaultPrevented"])(
    "should leave this page alone for a click carrying %s",
    (modifier) => {
      // a new tab or window, or a click something else has handled: the
      // question is not being arrived at on this page
      const { fold, seen, click } = wired();

      click(new StubElement("a", { href: "#qs-q1" }), { [modifier]: true });

      expect(fold.open).toBe(false);
      expect(seen).toEqual([]);
    },
  );

  it("should leave every other link alone", () => {
    const { fold, seen, click } = wired();

    click(new StubElement("a", { href: "#s-intro" }));
    click(new StubElement("a", { href: "#qs-gone" }));
    click(new StubElement("a", { href: "https://example.test/#qs-q1" }));
    click(new StubElement("button"));

    expect(fold.open).toBe(false);
    expect(seen).toEqual([]);
  });
});

describe("arriving at a question by its address", () => {
  it("should open the question the page loads at, and tell the caller it came by no link", () => {
    const { field, fold, seen } = wired("#qs-q1");

    // the browser scrolled to the summary before any script ran, so the card
    // is brought into view again once it is open
    expect(fold.open).toBe(true);
    expect(field.scrolled).toBe(true);
    // the handler is what puts the keyboard on the card, so a question reached
    // by address is the one the letter keys act on, as one reached by a link is
    expect(seen).toEqual([{ target: field, link: null }]);
  });

  it("should take the same step when back or forward lands on a question", () => {
    const { field, fold, seen, arrive } = wired();

    arrive("#qs-q1");

    expect(fold.open).toBe(true);
    expect(field.scrolled).toBe(true);
    expect(seen).toEqual([{ target: field, link: null }]);
  });

  it("should not pull a reader back to a question that was never folded, but still tell the caller", () => {
    const field = new StubElement("fieldset");

    const { seen } = installed(field, "#qs-q1");

    expect(field.scrolled).toBe(false);
    expect(seen).toEqual([{ target: field, link: null }]);
  });

  it("should leave every other fragment, and an empty one, alone", () => {
    const { field, fold, seen, arrive } = wired();

    for (const other of ["", "#s-intro", "#qs-gone"]) arrive(other);

    expect(fold.open).toBe(false);
    expect(field.scrolled).toBe(false);
    expect(seen).toEqual([]);
  });
});
