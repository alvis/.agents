import { describe, expect, it, vi } from "vitest";

import { checkAgentBrowser } from "./cli";

describe("agent-browser preflight", () => {
  it.each([
    ["a missing agent-browser binary", "definitely-not-an-installed-binary"],
    ["a non-zero agent-browser version check", "false"],
  ])("should report %s with exit code 2", (_case, binary) => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => checkAgentBrowser(binary)).toThrow(
      expect.objectContaining({ name: "CliExit", exitCode: 2 }),
    );
  });

  it("should pass a successful agent-browser version check", () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});

    checkAgentBrowser("true");

    expect(stderr).not.toHaveBeenCalled();
  });
});
