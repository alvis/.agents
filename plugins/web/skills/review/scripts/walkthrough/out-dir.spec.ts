import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { assertOutsideWorkingTree, TrackedOutputError } from "./out-dir";

/** creates a scratch directory removed after the test */
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "walk-out-dir-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

describe("fn:assertOutsideWorkingTree", () => {
  it.each([".git", ".jj"])(
    "should refuse a not-yet-created destination under a %s tree",
    (marker) => {
      const root = scratch();
      mkdirSync(join(root, marker));

      expect(() =>
        assertOutsideWorkingTree(join(root, "out", "walks")),
      ).toThrow(TrackedOutputError);
    },
  );

  it("should accept a destination outside every working tree", () => {
    const root = scratch();

    expect(() => assertOutsideWorkingTree(join(root, "walks"))).not.toThrow();
  });
});
