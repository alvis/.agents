import { describe, expect, it } from "vitest";

import { match } from "./publication-match.ts";

describe("fn:match", () => {
  it("should group only JSX files under the React scans", () => {
    const files = ["/r/Card.tsx", "/r/List.jsx", "/r/math.ts", "/r/theme.css", "/r/next.config.mjs"];

    expect(match(files)).toEqual([
      {
        files: ["/r/Card.tsx", "/r/List.jsx"],
        scans: [
          "standards/components/scan.md",
          "standards/accessibility/scan.md",
          "standards/hooks/scan.md",
          "standards/project-structure/scan.md",
          "standards/storybook/scan.md",
        ],
      },
    ]);
  });
});
