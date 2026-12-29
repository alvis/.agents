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
    "Make an 18-second film with a character, a chart, and a song",
    "produce the whole film from this brief",
    "Join these five shots into one film",
    "Use studio to run this film",
    "Make a 30-second film for our app",
    "Create a short film about our library",
    "Make a film with a strong visual style",
    "Make this script into a movie",
    "Turn these three finished shots into one film",
    "I want a short film about my grandmother",
    "Put these separately made shots together as one film",
    "Here is the brief.\nMake a film about the sea",
    "Make a product demo video for my CLI",
    "Create a narrated demo film of our app",
    "Make a product demo for our invoicing app",
    "Script a 90 second demo video for our product page",
    "Record a demo of our app with me on camera",
    "Help me rehearse my demo for Thursday",
    "Prepare a live demo for the conference",
    "Our sales demo runs long, fix it",
    "The demo is boring, viewers leave after ten seconds",
    "Build an interactive demo visitors can click through",
    "Suggest lines for my teleprompter",
  ])("should match the request: %s", (prompt) => {
    expect(isMatched(prompt)).toBe(true);
  });

  it.each([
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
    "Open the project in Android Studio and shoot a screen video",
    "create a film rating dashboard",
    "create a demo page for the product",
    "add a demo mode to the video player",
    "create a Movie model in Django",
    "create a movie tracker in Go",
    "make a list of movies to watch",
    "we need a movie search page",
    "put the clips in the video folder",
    "combine the clips array into one video object",
    "edit the clip path in the video element",
    "Open the video project in Visual Studio",
    "Set up Prisma Studio for the video table",
    "make the movie list load faster",
    "write a function that joins clips into a video",
    "refactor the studio component that shows videos",
    "seed the demo data",
    "Add a demo page for the date picker",
    "create a live demo component in Storybook",
    "Deploy the demo environment",
    "Fix the demo account login",
    "Prepare the demo data for staging",
    "refactor demo.ts",
    "write a class that records demo sessions",
    "build a teleprompter component",
  ])("should leave the software request alone: %s", (prompt) => {
    expect(isMatched(prompt)).toBe(false);
  });
});
