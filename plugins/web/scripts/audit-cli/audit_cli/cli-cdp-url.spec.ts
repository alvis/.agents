import { describe, expect, it, vi } from "vitest";

import { CliExit, checkAgentBrowser } from "./cli";

describe("audit CLI CDP URL plumbing", () => {
  it("reports a missing agent-browser binary with exit code 2", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let failure: unknown;
    try {
      checkAgentBrowser("definitely-not-an-installed-binary");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(CliExit);
    expect(failure).toMatchObject({ exitCode: 2 });
  });

  it("reports a non-zero agent-browser version check with exit code 2", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let failure: unknown;
    try {
      checkAgentBrowser("false");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(CliExit);
    expect(failure).toMatchObject({ exitCode: 2 });
  });

  it("passes a successful agent-browser version check", () => {
    const stderr = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    expect(() => checkAgentBrowser("true")).not.toThrow();
    expect(stderr).not.toHaveBeenCalled();
  });
});
