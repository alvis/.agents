import { describe, expect, it, vi } from "vitest";

import "./boot.ts";

/**
 * the attributes of the element the scheme's tokens hang off.
 *
 * the module acts as it is imported, so the page has to be in place before any
 * import runs, and nothing imported can help to build it. Deliberately without
 * a body: the module runs before one exists, and reaching for it here would
 * throw rather than quietly work in a test and fail on a real page.
 */
const attributes = vi.hoisted(() => {
  const held: Record<string, string> = {};
  vi.stubGlobal("document", {
    documentElement: {
      setAttribute: (name: string, value: string) => void (held[name] = value),
      removeAttribute: (name: string) => void delete held[name],
    },
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "essential.discover.scheme.v1" ? "dark" : null),
    setItem: () => undefined,
    removeItem: () => undefined,
  });

  return held;
});

describe("the script in the page's head", () => {
  it("should apply the saved scheme before the first paint", () => {
    // applying it any later shows the reader the system's colours and then
    // replaces them, which is the flash a manual override exists to remove
    expect(attributes).toStrictEqual({ "data-theme": "dark" });
  });
});
