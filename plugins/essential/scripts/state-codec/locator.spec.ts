import { describe, expect, it } from "vitest";

import { locatorTarget } from "./links.ts";

describe("fn:locatorTarget", () => {
  it("should resolve against the citing document", () => {
    expect(locatorTarget("works/a/state.mdcx", "../b/x.mdcx#r")).toEqual({ target: "works/b/x.mdcx", targetRef: "r" });
    expect(locatorTarget("works/a/state.mdcx", "artifacts/y.json")).toEqual({ target: "works/a/artifacts/y.json" });
    expect(locatorTarget("works/a/state.mdcx", "#r")).toEqual({ target: "works/a/state.mdcx", targetRef: "r" });
  });

  it("should resolve a uri whose first segment is works against the state root", () => {
    expect(locatorTarget("works/a/state/journal.mdcx", "works/a/artifacts/z.md")).toEqual({ target: "works/a/artifacts/z.md" });
  });

  it("should read a works/<id>/ locator as archive/<id>/ from inside that archived stream", () => {
    expect(locatorTarget("archive/a/state.mdcx", "works/a/artifacts/z.md")).toEqual({ target: "archive/a/artifacts/z.md" });
    expect(locatorTarget("archive/a/state.mdcx", "works/b/artifacts/z.md")).toEqual({ target: "works/b/artifacts/z.md" });
  });

  it("should give no target for a URL or a path leaving the root", () => {
    expect(locatorTarget("works/a/state.mdcx", "https://example.com/x")).toBeUndefined();
    expect(locatorTarget("works/a/state.mdcx", "../../../x")).toBeUndefined();
    expect(locatorTarget("works/a/state.mdcx", "works/../../x")).toBeUndefined();
  });
});
