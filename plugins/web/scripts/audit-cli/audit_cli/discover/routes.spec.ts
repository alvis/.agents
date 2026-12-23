import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DYNAMIC_WARNING, discoverSourceRoutes } from "./routes";

const fixture = join(
  import.meta.dirname,
  "../../../../tests/audit-cli/fixtures/nextjs_tree",
);

describe("source route discovery", () => {
  it("should map an app-router tree and warn only on dynamic segments", () => {
    const routes = discoverSourceRoutes(fixture);

    expect(
      routes.map((route) => [route.path, route.warning]),
    ).toEqual([
      ["/", null],
      ["/admin", null],
      ["/products/sample-slug", DYNAMIC_WARNING],
    ]);
  });

  it("should return no routes for a missing project", () => {
    expect(discoverSourceRoutes(join(fixture, "does-not-exist"))).toEqual([]);
  });

  it("should discover routes from a Next.js src/app tree", () => {
    const project = mkdtempSync(join(tmpdir(), "audit-routes-"));
    try {
      writeFileSync(join(project, "next.config.ts"), "export default {};\n");
      const app = join(project, "src", "app");
      mkdirSync(join(app, "blog", "[slug]"), { recursive: true });
      mkdirSync(join(app, "(marketing)", "pricing"), { recursive: true });
      writeFileSync(
        join(app, "page.tsx"),
        "export default function Page() { return null; }\n",
      );
      writeFileSync(
        join(app, "blog", "[slug]", "page.tsx"),
        "export default function BlogPage() { return null; }\n",
      );
      writeFileSync(
        join(app, "(marketing)", "pricing", "page.tsx"),
        "export default function PricingPage() { return null; }\n",
      );

      const routes = discoverSourceRoutes(project);

      expect(routes.map((route) => [route.path, route.warning]).sort()).toEqual(
        [
          ["/", null],
          ["/blog/sample-slug", DYNAMIC_WARNING],
          ["/pricing", null],
        ],
      );
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it("should discover Next pages routes while skipping API and private files", () => {
    const project = mkdtempSync(join(tmpdir(), "audit-pages-"));
    try {
      writeFileSync(join(project, "next.config.js"), "opaque config marker");
      mkdirSync(join(project, "pages", "products", "[id]"), {
        recursive: true,
      });
      writeFileSync(join(project, "pages", "index.tsx"), "opaque page marker");
      writeFileSync(
        join(project, "pages", "products", "[id]", "index.tsx"),
        "opaque page marker",
      );
      writeFileSync(
        join(project, "pages", "_app.tsx"),
        "opaque private marker",
      );
      mkdirSync(join(project, "pages", "api"), { recursive: true });
      writeFileSync(
        join(project, "pages", "api", "health.ts"),
        "opaque api marker",
      );

      const routes = discoverSourceRoutes(project);

      expect(routes).toEqual([
        expect.objectContaining({ path: "/" }),
        expect.objectContaining({
          path: "/products/sample-slug",
          framework: "nextjs-pages",
          warning: DYNAMIC_WARNING,
        }),
      ]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it("should discover React Router declarations and normalize dynamic and splat paths", () => {
    const project = mkdtempSync(join(tmpdir(), "audit-vite-"));
    try {
      writeFileSync(join(project, "vite.config.ts"), "opaque config marker");
      writeFileSync(
        join(project, "package.json"),
        '{"dependencies":{"react-router-dom":"x"}}',
      );
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "src", "routes.tsx"),
        '<Route path="/products/:id" /><Route path="/docs/*" /> const route = { path: "/about/" };',
      );

      const routes = discoverSourceRoutes(project);

      expect(routes).toEqual([
        expect.objectContaining({
          path: "/products/sample-slug",
          framework: "vite-rr",
          warning: DYNAMIC_WARNING,
        }),
        expect.objectContaining({
          path: "/docs/sample-slug",
          framework: "vite-rr",
          warning: DYNAMIC_WARNING,
        }),
        expect.objectContaining({ path: "/about", framework: "vite-rr" }),
      ]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it("should terminate deterministically when a source tree contains a symlink cycle", () => {
    const project = mkdtempSync(join(tmpdir(), "audit-routes-cycle-"));
    try {
      writeFileSync(join(project, "next.config.js"), "opaque config marker");
      const app = join(project, "app");
      mkdirSync(app, { recursive: true });
      writeFileSync(join(app, "page.tsx"), "opaque page marker");
      symlinkSync(app, join(app, "cycle"), "dir");

      expect(discoverSourceRoutes(project).map((route) => route.path)).toEqual([
        "/",
      ]);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
