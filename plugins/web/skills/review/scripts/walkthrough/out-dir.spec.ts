import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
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

  it.each(["", "walks"])("should refuse a link into a working tree, followed by '%s'", (child) => {
    const root = scratch();
    const tree = join(root, "tree");
    mkdirSync(join(tree, ".git"), { recursive: true });
    mkdirSync(join(tree, "evidence"));
    symlinkSync(join(tree, "evidence"), join(root, "linked"));

    expect(() => assertOutsideWorkingTree(join(root, "linked", child))).toThrow(TrackedOutputError);
  });

  it("should accept a destination outside every working tree", () => {
    const root = scratch();

    expect(() => assertOutsideWorkingTree(join(root, "walks"))).not.toThrow();
  });
});
