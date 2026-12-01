import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const { request_patterns: patterns } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../hooks/context.json"), "utf8"),
) as { request_patterns: string[] };

// domain-context.ts compiles every request pattern with the "i" flag
const matches = (prompt: string): boolean =>
  patterns.some((pattern) => new RegExp(pattern, "i").test(prompt));

describe("creative request patterns", () => {
  it.each([
    "can you make a fun video for my sister's 30th birthday?",
    "Create a motion video for our product launch",
    "produce a music video for this track",
    "design an Instagram reel for the new collection",
    "record the client's approval of render v3",
    "help me with storytelling for our launch",
    "punch up this video script so people keep watching",
    "write a hook for my reel about instant ramen",
    "why does my video lose viewers after three seconds?",
    "how do I make viral videos for a boring brand?",
    "write a hook for my YouTube video",
    "help me write a script for my YouTube video",
    "why does nobody share my videos",
    "make my TikTok more engaging",
    "punch up the storyboard for our launch film",
    "make a 30-second showreel as if you were a niche branding studio",
    "create a product reel for our app",
  ])("should load the creative workflow for %j", (prompt) => {
    expect(matches(prompt)).toBe(true);
  });

  it.each([
    "Create a React component that renders a video",
    "create a video player component",
    "design the video upload endpoint",
    "make the video autoplay on mobile",
    "make a short video clip of the bug for the issue",
    "create a reel component",
    "write a React hook for the video player",
    "add a git hook for the video upload script",
    "tell me the story of how this bug was found",
    "useEffect hook in the video playback",
    "build a video stories carousel in React",
    "add a data storytelling section to the dashboard",
    "train a model to detect viral content",
    "write a hook for the video state",
    "the ad scripts are blocking page load",
  ])("should leave %j to other plugins", (prompt) => {
    expect(matches(prompt)).toBe(false);
  });
});
