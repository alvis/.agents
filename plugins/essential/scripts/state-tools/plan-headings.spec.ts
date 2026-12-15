import { describe, expect, it } from "vitest";

import { checkpointOf, isFence, placesSubheading, sectionHeading } from "./plan-headings.ts";

import type { PlanHeading } from "./plan-headings.ts";

describe("fn:sectionHeading", () => {
  it.each([
    ["a canonical heading after an emoji", "## 🎯 Goal", { name: "goal", title: "Goal" }],
    ["a level-three canonical heading", "### Out of scope", { name: "out of scope", title: "Out of scope" }],
    ["a non-canonical section heading", "## 🧪 Tests", { name: undefined, title: "Tests" }],
    ["a heading that only starts with a canonical word", "### 🎯 Goal and Requirements", { name: undefined, title: "Goal and Requirements" }],
    ["a level-one title", "# Goal", undefined],
    ["a level-four heading", "#### Goal", undefined],
    ["prose", "Goal: ship it", undefined],
  ])("should read %s", (_, line, heading) => {
    expect(sectionHeading(line)).toEqual(heading);
  });
});

describe("fn:placesSubheading", () => {
  it.each([
    ["a checkpoint inside Tasks", "tasks", "EXPLORE", true],
    ["a checkpoint inside Boundary", "boundary", "EXPLORE", false],
    ["Expected Delivery inside Requirements", "requirements", "Expected Delivery", true],
    ["an unlisted subheading inside Tasks", "tasks", "Dependencies", false],
  ] as const)("should judge %s", (_, section: PlanHeading, title, placed) => {
    expect(placesSubheading(section, title)).toBe(placed);
  });
});

describe("fn:checkpointOf", () => {
  it.each([
    ["an uppercase checkpoint", "IMPLEMENTATION", "IMPLEMENTATION"],
    ["a checkpoint followed by punctuation", "Review — after GEN", "REVIEW"],
    ["a longer word that starts with a checkpoint", "Reviewers", undefined],
    ["a checkpoint word followed by more words", "Implementation notes", undefined],
    ["another heading", "Rollout notes", undefined],
  ])("should read %s", (_, title, checkpoint) => {
    expect(checkpointOf(title)).toBe(checkpoint);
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
