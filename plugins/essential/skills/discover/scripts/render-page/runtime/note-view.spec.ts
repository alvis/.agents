import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { paintRows, rowItem, rowsOf } from "./note-view.ts";
import { emptyState } from "./store.ts";

import type { NoteRow } from "./note-view.ts";
import type { SavedState } from "./store.ts";

/**
 * builds a state holding the given notes
 * @param change what the state holds beyond nothing
 * @returns the state
 */
function state(change: Partial<SavedState>): SavedState {
  return { ...emptyState(), ...change };
}

/**
 * builds a row to draw
 * @param change what the row says beyond the defaults
 * @returns the row
 */
function row(change: Partial<NoteRow> = {}): NoteRow {
  return {
    sectionId: "risks",
    sectionLabel: "Risks",
    quote: null,
    note: "worth watching",
    excerptId: null,
    ...change,
  };
}

/** opens a page a row can be drawn on. */
function openPage(): void {
  vi.stubGlobal("document", {
    createElement: (tag: string) => new StubElement(tag),
  });
}

/**
 * draws a row on a page of its own
 * @param held the row to draw
 * @param bare whether the row is drawn inside its own section
 * @returns the drawn item
 */
function draw(held: NoteRow, bare: boolean): StubElement {
  openPage();

  return presentAs(rowItem(held, bare));
}

/**
 * reads an element's text, its own children included
 * @param held the element to read
 * @returns every text it draws, in document order
 */
function texts(held: StubElement): string[] {
  return [
    ...(held.textContent ? [held.textContent] : []),
    ...held.children.flatMap(texts),
  ];
}

describe("fn:rowsOf", () => {
  it("should list a section's own note, then its excerpts", () => {
    // the section note is about the whole section, so it reads as the heading
    // the excerpts under it qualify
    const rows = rowsOf(
      state({
        annotations: { risks: "worth watching" },
        excerpts: { risks: [{ id: "e1", quote: "a passage", note: "why" }] },
      }),
      new Map([["risks", "Risks"]]),
    );

    expect(rows).toStrictEqual([
      {
        sectionId: "risks",
        sectionLabel: "Risks",
        quote: null,
        note: "worth watching",
        excerptId: null,
      },
      {
        sectionId: "risks",
        sectionLabel: "Risks",
        quote: "a passage",
        note: "why",
        excerptId: "e1",
      },
    ]);
  });

  it("should follow the order the sections were given in", () => {
    // the map arrives in document order, so the drawer lists notes in the
    // order the reader met the passages rather than by section id
    const rows = rowsOf(
      state({ annotations: { risks: "second", intro: "first" } }),
      new Map([
        ["intro", "Intro"],
        ["risks", "Risks"],
      ]),
    );

    expect(rows.map(({ note }) => note)).toStrictEqual(["first", "second"]);
  });

  it("should not count a section note that is only whitespace", () => {
    // clearing a note leaves the key behind, and an empty row is one the
    // reader cannot remove because there is nothing there to press
    const rows = rowsOf(
      state({ annotations: { risks: "   " } }),
      new Map([["risks", "Risks"]]),
    );

    expect(rows).toStrictEqual([]);
  });

  it("should skip a section holding no notes at all", () => {
    expect(rowsOf(emptyState(), new Map([["risks", "Risks"]]))).toStrictEqual([]);
  });

  it("should carry each section's title and each excerpt's card into its rows", () => {
    const rows = rowsOf(
      state({
        annotations: { risks: "watch" },
        excerpts: { risks: [{ id: "e1", quote: "q", note: "n", card: { ref: "P04", label: "Step order" } }] },
      }),
      new Map([["risks", "Risks"]]),
      new Map([["risks", "What can go wrong"]]),
    );

    expect(rows).toMatchObject([
      { sectionTitle: "What can go wrong" },
      { sectionTitle: "What can go wrong", card: { ref: "P04", label: "Step order" } },
    ]);
  });
});

describe("fn:rowItem", () => {
  it("should name the section it came from, and link back to it", () => {
    // the drawer lists notes far from their passages, so the label has to be
    // the way back rather than only a caption
    const where = draw(row(), false).querySelector("a");

    expect(where).toMatchObject({ textContent: "Risks", href: "#s-risks" });
  });

  it("should leave the section unnamed when drawn inside it", () => {
    // the section's own heading already says it, and repeating it reads as a
    // second, wrong heading
    const item = draw(row(), true);

    expect(texts(item)).not.toContain("Risks");
  });

  it("should show the passage a note is about", () => {
    const item = draw(row({ quote: "a passage", excerptId: "e1" }), true);

    expect(texts(item)).toContain("a passage");
  });

  it("should draw no quote for a whole-section note", () => {
    const item = draw(row(), true);

    expect(item.querySelector("q")).toBeNull();
  });

  it("should say what an excerpt with no note is", () => {
    // a highlight saved without a note is deliberate, and an empty paragraph
    // is one the reader cannot tell from a rendering fault
    const item = draw(row({ quote: "a passage", note: "  ", excerptId: "e1" }), true);
    const text = item.querySelector("p")!;

    expect(text.textContent).toBe("Highlighted, no note");
    expect(text.classList.contains("is-empty")).toBe(true);
  });

  it("should name the section and excerpt a row belongs to, so a press knows what it edits", () => {
    const item = draw(row({ quote: "a passage", excerptId: "e1" }), true);

    expect(item.dataset).toMatchObject({ noteRow: "risks", noteExcerpt: "e1" });
  });

  it("should give every row its own edit and remove controls", () => {
    const item = draw(row(), true);

    expect(item.querySelector("[data-note-edit]")).not.toBeNull();
    expect(item.querySelector("[data-note-drop]")).not.toBeNull();
  });

  it("should leave a whole-section row without an excerpt to name", () => {
    const item = draw(row(), true);

    expect(item.dataset.noteExcerpt).toBeUndefined();
  });

  it("should draw an excerpt's card on its row", () => {
    const item = draw(row({ quote: "q", excerptId: "e1", card: { ref: "P04", label: "Step order" } }), true);

    expect(texts(item)).toContain("P04 · Step order");
  });
});

describe("fn:paintRows", () => {
  it("should replace whatever the list already held with one item per note", () => {
    // the list is repainted on every change, and appending instead would show
    // the reader each note once per edit
    const list = new StubElement("ul", {}, [new StubElement("li")]);
    openPage();

    paintRows(presentAs(list), [row(), row({ note: "another" })], true);

    expect(list.children).toHaveLength(2);
    expect(texts(list)).toEqual(expect.arrayContaining(["worth watching", "another"]));
  });

  it("should empty the list when the last note goes", () => {
    const list = new StubElement("ul", {}, [new StubElement("li")]);
    openPage();

    paintRows(presentAs(list), [], true);

    expect(list.children).toStrictEqual([]);
  });
});
