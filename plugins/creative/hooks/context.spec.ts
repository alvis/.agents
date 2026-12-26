import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const { request_patterns: patterns } = JSON.parse(
  readFileSync(new URL("./context.json", import.meta.url), "utf8"),
) as { request_patterns: string[] };

/**
 * decides as Essential's domain matcher does: any pattern, ignoring case.
 * @param prompt what a user typed
 * @returns whether the creative workflow is loaded
 */
const isMatched = (prompt: string): boolean =>
  patterns.some((pattern) => new RegExp(pattern, "i").test(prompt));

describe("creative request patterns", () => {
  it.each([
    "Cut this interview down to two minutes",
    "Edit my talking head video for LinkedIn",
    "Trim the screen recording and add captions",
    "Remove the ums and long pauses from my recording",
    "Turn the webinar into five short clips",
    "Pull highlights from yesterday's podcast episode",
    "This cut feels jumpy, can you fix it?",
    "The video feels slow in the middle",
    "Add subtitles to my launch video",
    "Hide the jump cuts with b-roll",
    "write me a birthday song for my dad",
    "I need a song for our wedding",
    "Turn this poem into a song",
    "make a jingle for our bakery",
    "Compose music for my film",
    "Write a score for the trailer",
    "find the beats in take.mp3",
    "What's the tempo of demo.mp3?",
    "mix and master this instrumental",
    "Write a lullaby for my son",
    "Find the BPM of this track",
    "write a song for our wedding service",
    "Make a score to go under my wedding video",
    "Hi Claude,\nplease write a song for my daughter",
    "The character looks stiff when it turns",
    "I want my character to walk and turn",
    "Make the penguin dance",
    "Animate two rabbits hugging",
    "use motion capture for the walk",
    "Fix the walk cycle",
    "Build a character that can walk and dance",
    "I need a character that acts out this script",
    "choreograph the chorus of our song",
    "Make a musical starring my cat",
    "Make a short musical where two rabbits argue",
    "create a musical number for the finale",
  ])("should match the request: %s", (prompt) => {
    expect(isMatched(prompt)).toBe(true);
  });

  it.each([
    "Edit the video upload form",
    "Trim whitespace from the recordings column",
    "Cut the build time of the video service's backend",
    "Remove silences from the audio parser output",
    "Get the highlights of the interviews table",
    "Make the talks page show clips",
    "The edit page feels slow",
    "The video player looks choppy on Safari",
    "Add captions support to the video component",
    "Cut a release branch",
    "Shorten the function in edit.ts",
    "Edit the paragraph about our recent talks",
    "create a song list component in React",
    "Write a function that returns all songs by artist",
    "Write a query to list songs",
    "add a Song class in models.ts for the music catalog",
    "fix the music player playback",
    "Create a REST service for lyrics",
    "Refactor the word times recordings",
    "Write unit tests for the instrumental variable estimator",
    "Compute a relevance score for each video",
    "Fix the music streaming bug in the backend",
    "The celery beat keeps track of jobs",
    "what tempo should our sprints have",
    "score the candidates and record the decision",
    "Event choreography between the order and billing services",
    "Animate the characters of the headline one by one",
    "the parser turns each character into a token",
    "escape the character when the regex runs",
    "make a musical notes component",
    "let the user walk through the setup",
    "make the cursor jump to the next line",
    "Have the agent walk the tree",
    "Character limit runs out in the tweet box",
    "fix the bug where characters turn invisible after respawn",
    "my dog runs away every morning",
    "make a list of musical instruments",
  ])("should leave the software request alone: %s", (prompt) => {
    expect(isMatched(prompt)).toBe(false);
  });
});
