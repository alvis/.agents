import { describe, expect, it } from "vitest";

import { isFence, sectionHeading } from "./plan-headings.ts";

describe("fn:sectionHeading", () => {
  it.each([
    ["a canonical heading after an emoji", "## 🎯 Goal", { name: "goal" }],
    ["a level-three canonical heading", "### Out of scope", { name: "out of scope" }],
    ["a non-canonical section heading", "## 🧪 Tests", { name: undefined }],
    ["a heading that only starts with a canonical word", "### 🎯 Goal and Requirements", { name: undefined }],
    ["a level-one title", "# Goal", undefined],
    ["a level-four heading", "#### Goal", undefined],
    ["prose", "Goal: ship it", undefined],
  ])("should read %s", (_, line, heading) => {
    expect(sectionHeading(line)).toEqual(heading);
  });
});

describe("fn:isFence", () => {
  it.each([
    ["a backtick fence", "```ts", true],
    ["an indented tilde fence", "  ~~~", true],
    ["inline code", "use `code` here", false],
  ])("should judge %s", (_, line, fence) => {
    expect(isFence(line)).toBe(fence);
  });
});
