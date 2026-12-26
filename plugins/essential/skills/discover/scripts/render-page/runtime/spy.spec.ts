import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installSectionSpy } from "./spy.ts";

/** what the observer tells the installer about the sections it watches. */
type Notify = (entries: { isIntersecting: boolean; target: { id: string } }[]) => void;

/**
 * installs the spy on a drawer, over an observer a test drives itself
 * @param root the drawer holding the links
 * @param sections the sections the document reports
 * @returns what the observer was told to watch, its callback and its options
 */
function installed(
  root: StubElement,
  sections: StubElement[] = [],
): {
  observed: StubElement[];
  notify: Notify;
  options: IntersectionObserverInit | undefined;
} {
  const observed: StubElement[] = [];
  const built: { notify: Notify; options: IntersectionObserverInit | undefined }[] = [];
  vi.stubGlobal("document", { querySelectorAll: () => sections });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: Notify, options?: IntersectionObserverInit) {
        built.push({ notify, options });
      }
      observe(node: StubElement): void {
        observed.push(node);
      }
    },
  );
  installSectionSpy(presentAs(root));

  return { observed, ...built[0]! };
}

/**
 * builds a drawer holding one nav link per section id
 * @param ids the section ids to link to
 * @returns the drawer root
 */
function drawer(ids: string[]): StubElement {
  return new StubElement("aside", { class: "drawer" }, [
    new StubElement(
      "nav",
      { class: "drawer-nav" },
      ids.map((id) => new StubElement("a", { "data-section-link": "", href: `#${id}` })),
    ),
  ]);
}

/**
 * finds a nav link by the section it points at.
 *
 * by href rather than by position, so a test says which section it means
 * rather than which place in the nav that section happens to occupy.
 * @param root the drawer to search
 * @param id the section id
 * @returns the link
 */
function link(root: StubElement, id: string): StubElement {
  const found = root
    .querySelectorAll("a")
    .find((node) => node.getAttribute("href") === `#${id}`);
  if (!found) throw new Error(`no link for ${id}`);

  return found;
}

describe("fn:installSectionSpy", () => {
  it("should watch every section the page declares", () => {
    const sections = [new StubElement("section", { id: "a", "data-section": "" })];

    const { observed } = installed(drawer(["a"]), sections);

    expect(observed).toStrictEqual(sections);
  });

  it("should mark exactly one link, dropping the mark off the others", () => {
    const root = drawer(["a", "b"]);
    const { notify } = installed(root);

    notify([{ isIntersecting: true, target: { id: "a" } }]);
    notify([{ isIntersecting: true, target: { id: "b" } }]);

    expect(link(root, "a").getAttribute("aria-current")).toBeNull();
    expect(link(root, "b").getAttribute("aria-current")).toBe("location");
  });

  it("should ignore a section leaving the band, not just one entering it", () => {
    // both directions arrive through the same callback, and treating a
    // departure as an arrival would move the mark to whatever just scrolled off
    const root = drawer(["a", "b"]);
    const { notify } = installed(root);

    notify([{ isIntersecting: true, target: { id: "a" } }]);
    notify([{ isIntersecting: false, target: { id: "b" } }]);

    expect(link(root, "a").getAttribute("aria-current")).toBe("location");
  });

  it("should read the middle band of the viewport, not its whole height", () => {
    // a full-height band marks every section on screen at once, which on a
    // short page is all of them
    const { options } = installed(drawer([]));

    expect(options).toStrictEqual({ rootMargin: "-20% 0px -70% 0px" });
  });
});
