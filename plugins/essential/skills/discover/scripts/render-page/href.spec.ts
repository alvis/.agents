import { describe, expect, it } from "vitest";

import { allowedHref, localHref, remoteHref, schemeOf } from "./href.ts";

describe("fn:schemeOf", () => {
  it("should lower-case what it reads", () => {
    expect(schemeOf("HTTPS://example.test/x")).toEqual("https:");
  });

  it("should find no scheme in a relative path", () => {
    expect(schemeOf("./assets/x.png")).toBeUndefined();
  });

  // the whole reason this lives in one module: a browser drops these before
  // it parses, so a check that runs before the same strip is checking a
  // different string from the one the URL parser will see
  it.each([
    [" javascript:alert(1)", "a leading space"],
    ["jav\tascript:alert(1)", "a tab inside the scheme"],
    ["jav\nascript:alert(1)", "a newline inside the scheme"],
    ["java\u0000script:alert(1)", "a NUL inside the scheme"],
  ])("should see through %j (%s)", (href) => {
    expect(schemeOf(href)).toEqual("javascript:");
  });
});

describe("fn:allowedHref", () => {
  it.each(["http://example.test/x", "https://example.test/x", "mailto:a@b.test", "../notes/x.html"])(
    "should allow %s",
    (href) => {
      expect(allowedHref(href)).toBe(true);
    },
  );

  it.each([
    "jav\tascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
  ])("should refuse %j", (href) => {
    expect(allowedHref(href)).toBe(false);
  });
});

describe("fn:localHref", () => {
  it.each([" #a", "\t#a"])("should call %j local to the page", (href) => {
    expect(localHref(href)).toBe(true);
  });

  it.each(["/a.png", "https://x/y#a", ""])(
    "should not call %j local to the page",
    (href) => {
      expect(localHref(href)).toBe(false);
    },
  );
});

describe("fn:remoteHref", () => {
  it.each(["data:text/plain,x", "mailto:a@b"])(
    "should call %s remote",
    (src) => {
      expect(remoteHref(src)).toBe(true);
    },
  );

  it.each(["/a.png"])(
    "should call %s local",
    (src) => {
      expect(remoteHref(src)).toBe(false);
    },
  );

  // the reason there is one reader rather than two: the pattern this replaced
  // was anchored on the raw string, so every one of these read as local
  it.each([" https://x/y", "http\t://x/y", " //x/y"])(
    "should see through %j",
    (src) => {
      expect(remoteHref(src)).toBe(true);
    },
  );
});
