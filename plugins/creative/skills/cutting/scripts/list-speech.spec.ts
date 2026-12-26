import { describe, expect, it } from "vitest";

import { listSpeech } from "./list-speech.ts";

import type { Word } from "./words.ts";

/**
 * speaks words of a quarter second with a breath of nothing between them.
 * @param text words separated by spaces
 * @param start second at which the first one starts
 * @returns timed words
 */
const speak = (text: string, start: number): Word[] =>
  text.split(" ").map((word, index) => ({
    text: word,
    start: start + index * 0.25,
    end: start + (index + 1) * 0.25,
    isEvent: false,
  }));

describe("fn:listSpeech", () => {
  it("should print one line per phrase with the silence between them", () => {
    expect(listSpeech([...speak("It works.", 1), ...speak("Try it.", 3)])).toBe(
      [
        "   1.00    1.50  It works.",
        "        1.50 silent",
        "   3.00    3.50  Try it.",
      ].join("\n"),
    );
  });

  it("should mark hesitations without judging words that can carry meaning", () => {
    expect(listSpeech(speak("Um, so I like it", 0))).toBe(
      "   0.00    1.25  {Um, 0.00-0.25} so I like it",
    );
  });

  it("should mark the first attempt of words said twice in a row", () => {
    expect(listSpeech(speak("it finds it finds every every file", 0))).toBe(
      "   0.00    1.75  {again: 0.00-0.50} it finds it finds {again: 1.00-1.25} every every file",
    );
  });

  it("should point takes of one line at each other despite hesitations", () => {
    const lines = listSpeech([
      ...speak("Most teams lose", 0),
      ...speak("um most teams lose hours", 2),
    ]).split("\n");

    expect(lines[0]).toContain("<opens like 2.00>");
    expect(lines[2]).toContain("<opens like 0.00>");
  });

  it("should show laughter as something to keep in mind, not as a word", () => {
    expect(
      listSpeech([
        ...speak("Right.", 0),
        { text: "(laughter)", start: 0.3, end: 1, isEvent: true },
      ]),
    ).toBe("   0.00    1.00  Right. (laughter 0.30-1.00)");
  });
});
