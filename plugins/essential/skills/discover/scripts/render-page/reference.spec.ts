import { describe, expect, it } from "vitest";

import { isSvgPath, mimeOf } from "./reference.ts";

describe("fn:mimeOf", () => {
  it.each([
    ["a.JPG", "image/jpeg"],
    ["a.svg", "image/svg+xml"],
    ["a.webp", "image/webp"],
  ])("should name %s as %s", (path, type) => {
    expect(mimeOf(path, "b")).toEqual(type);
  });

  // a wrong type produces a broken picture at read time with nothing to say
  // why, so it is refused rather than guessed at
  it("should refuse a file with no extension", () => {
    expect(() => mimeOf("noextension", "b")).toThrow(/has no extension this can inline/);
  });
});

describe("fn:isSvgPath", () => {
  it.each(["a.SVG", "deep/a.svg?v=1"])("should call %s an svg", (src) => {
    expect(isSvgPath(src)).toBe(true);
  });

  it.each(["svg", "a.svgz"])("should not call %s an svg", (src) => {
    expect(isSvgPath(src)).toBe(false);
  });
});
