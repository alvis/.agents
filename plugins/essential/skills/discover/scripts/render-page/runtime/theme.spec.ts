import { describe, expect, it } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import {
  installScheme,
  readScheme,
  SCHEME_KEY,
} from "./theme.ts";

import type { Store } from "./store.ts";

/**
 * builds a store backed by a map, so a test can read what was written
 * @param seed the entries the store starts with
 * @returns the store and the map behind it
 */
function store(seed: Record<string, string> = {}): Store & { kept: Map<string, string> } {
  const kept = new Map(Object.entries(seed));

  return {
    kept,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

/**
 * builds the scheme control as the page renders it
 * @returns the button, holding its state span
 */
function control(): StubElement {
  return new StubElement("button", { "data-scheme-toggle": "" }, [
    new StubElement("span", { "data-scheme-state": "" }),
  ]);
}

describe("fn:readScheme", () => {
  it("should treat anything unrecognised as no choice at all", () => {
    // an older or hand-edited entry must not put the page in a state the
    // control cannot cycle out of
    expect(readScheme(store({ [SCHEME_KEY]: "sepia" }))).toBe("auto");
  });
});

describe("fn:installScheme", () => {
  it("should show and apply the saved scheme before any press, and cycle on from it", () => {
    const root = new StubElement("html");
    const button = control();
    installScheme(presentAs(button), presentAs(root), store({ [SCHEME_KEY]: "light" }));

    expect(root.attributes["data-theme"]).toBe("light");
    expect(button.children[0].textContent).toBe("Light");
    // the attribute is what picks the icon, so a name that says "Light" beside
    // a moon would be a silent lie to anyone who can see it
    expect(button.attributes["data-scheme"]).toBe("light");

    button.dispatch("click");

    expect(root.attributes["data-theme"]).toBe("dark");
    expect(button.children[0].textContent).toBe("Dark");
  });

  it("should cycle, persist, and relabel on each press", () => {
    const root = new StubElement("html");
    const button = control();
    const kept = store();
    installScheme(presentAs(button), presentAs(root), kept);

    const walked: (string | undefined)[] = [];
    for (let press = 0; press < 4; press += 1) {
      button.dispatch("click");
      walked.push(root.attributes["data-theme"]);
    }

    expect(walked).toStrictEqual(["light", "dark", undefined, "light"]);
    // the glyph follows the cycle even where the root carries no attribute
    expect(button.attributes["data-scheme"]).toBe("light");
    expect(kept.kept.get(SCHEME_KEY)).toBe("light");
    expect(button.children[0].textContent).toBe("Light");
  });
});
