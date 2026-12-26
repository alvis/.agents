import { describe, expect, it } from "vitest";

import { CliExit, parseArguments } from "./walk";

describe("fn:parseArguments", () => {
  it("should parse a phone visit with its conditions", () => {
    expect(
      parseArguments([
        "start",
        "--visit",
        "phone",
        "--out",
        "/tmp/walks",
        "--url",
        "http://127.0.0.1:4817/",
        "--device",
        "iPhone 14",
        "--seed",
        "42",
        "--network",
        "slow",
        "--cold",
      ]),
    ).toEqual({
      command: "start",
      name: "phone",
      out: "/tmp/walks",
      url: "http://127.0.0.1:4817/",
      device: "iPhone 14",
      viewport: null,
      seed: 42,
      network: "slow",
      cold: true,
      cdp: null,
      redact: false,
    });
  });

  it("should pass every token after -- through as the browser command", () => {
    expect(
      parseArguments([
        "act",
        "--visit",
        "/tmp/walks/phone",
        "--redact",
        "--",
        "fill",
        "#pw",
        "--secret-looking-value",
      ]),
    ).toEqual({
      command: "act",
      visit: "/tmp/walks/phone",
      redact: true,
      look: false,
      browserCommand: ["fill", "#pw", "--secret-looking-value"],
    });
  });

  it("should reject a device in an attached browser, whose scale cannot be matched", () => {
    expect(() =>
      parseArguments([
        "start",
        "--visit",
        "v",
        "--out",
        "/tmp/w",
        "--url",
        "http://x/",
        "--device",
        "iPhone 14",
        "--cdp",
        "9222",
      ]),
    ).toThrow(CliExit);
  });

  it("should reject a visit with both a device and a viewport", () => {
    expect(() =>
      parseArguments([
        "start",
        "--visit",
        "v",
        "--out",
        "/tmp/w",
        "--url",
        "http://x/",
        "--device",
        "iPhone 14",
        "--viewport",
        "1440x900",
      ]),
    ).toThrow(CliExit);
  });
});
