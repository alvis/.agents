import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const { request_patterns: patterns } = JSON.parse(
  readFileSync(new URL("./context.json", import.meta.url), "utf8"),
) as { request_patterns: string[] };

/**
 * decides as Essential's domain matcher does: any pattern, ignoring case.
 * @param prompt what a user typed
 * @returns whether the marketing workflow is loaded
 */
const isMatched = (prompt: string): boolean =>
  patterns.some((pattern) => new RegExp(pattern, "i").test(prompt));

describe("marketing request patterns", () => {
  it.each([
    "/marketing:launch our new editor",
    "Plan the launch of our new editor as a product launch",
    "We are launching our invoicing feature in March",
    "help me launch my startup",
    "I want to launch my app next month",
    "launch the site to the public on Thursday",
    "Write a go-to-market plan for the clinic tool",
    "Prepare our Product Hunt listing",
    "Draft a Show HN post",
    "write the launch email for the beta",
    "Announce our price increase to customers",
    "Write a post announcing the new Slack integration",
    "Why did our launch get so few customers?",
    "We launched on Tuesday and nobody signed up",
    "Write a positioning statement for the API",
    "What should happen on launch day?",
  ])("should match the request: %s", (prompt) => {
    expect(isMatched(prompt)).toBe(true);
  });

  it.each([
    "launch the app",
    "launch my app and take a screenshot",
    "Launch the browser and open localhost",
    "launch a subagent to review the feature",
    "launch the beta build in the simulator",
    "Launch the dev server",
    "fix the launch.json configuration",
    "add a launch button to the toolbar",
    "the job fails to launch on the cluster",
    "fix the CSS positioning of the tooltip",
    "announce the new value to the screen reader",
    "announce the release event on the websocket",
    "install Google Tag Manager (GTM)",
    "marketing: true",
    "fix(marketing): correct the README link",
  ])("should leave the software request alone: %s", (prompt) => {
    expect(isMatched(prompt)).toBe(false);
  });
});
