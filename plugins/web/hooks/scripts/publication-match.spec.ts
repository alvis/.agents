import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { match } from "./publication-match.ts";

function createRepository(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "publication-match-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "{}");
  }
  return root;
}

describe("fn:match", () => {
  it("should group files inside a Next.js package and stylesheets anywhere, without claiming JSX by extension", () => {
    const root = createRepository(["apps/web/package.json", "apps/web/next.config.ts", "packages/ui/package.json"]);
    const [page, env, style, button, sheet, math] = [
      "apps/web/app/page.tsx",
      "apps/web/src/env.ts",
      "apps/web/app/globals.css",
      "packages/ui/Button.tsx",
      "packages/ui/theme.css",
      "src/math.ts",
    ].map((file) => join(root, file));

    expect(match([page, env, style, button, sheet, math], root)).toEqual([
      { files: [page, env], scans: ["standards/testing/scan.md", "standards/design/scan.md"] },
      { files: [style, sheet], scans: ["standards/css/scan.md", "standards/design/scan.md", "standards/theming/scan.md"] },
    ]);
  });
});
