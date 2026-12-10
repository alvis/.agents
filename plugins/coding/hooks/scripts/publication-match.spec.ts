import { describe, expect, it } from "vitest";

import { match } from "./publication-match.ts";

describe("fn:match", () => {
  it("should group TypeScript, Python, and Rust files under their language scans", () => {
    const files = ["/r/a.ts", "/r/B.tsx", "/r/c.mts", "/r/d.cts", "/r/e.py", "/r/f.rs", "/r/g.jsx", "/r/h.css", "/r/README.md"];

    expect(match(files)).toEqual([
      { files: ["/r/a.ts", "/r/B.tsx", "/r/c.mts", "/r/d.cts"], scans: ["standards/typescript/scan.md"] },
      { files: ["/r/e.py"], scans: ["standards/python/scan.md"] },
      { files: ["/r/f.rs"], scans: ["standards/rust/scan.md"] },
    ]);
  });
});
