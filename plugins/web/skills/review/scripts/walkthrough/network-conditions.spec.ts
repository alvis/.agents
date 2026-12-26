import { describe, expect, it } from "vitest";

import { devToolsHost } from "./network-conditions";

describe("fn:devToolsHost", () => {
  it.each([
    ["9222", "127.0.0.1:9222"],
    ["ws://127.0.0.1:59038/devtools/browser/abc", "127.0.0.1:59038"],
    ["http://localhost:9333", "localhost:9333"],
  ])("should map %s to its DevTools host", (cdp, host) => {
    expect(devToolsHost(cdp)).toBe(host);
  });
});
