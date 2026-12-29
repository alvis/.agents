import { describe, expect, it } from "vitest";

import { groupPhrases, parseWords } from "./words.ts";

describe("fn:parseWords", () => {
  it("should read a word list with spacing, speakers, and sounds", () => {
    const words = parseWords(
      {
        words: [
          { text: "Hi.", start: 0.1, end: 0.4, type: "word", speaker_id: "a" },
          { text: " ", start: 0.4, end: 0.5, type: "spacing", speaker_id: "a" },
          { text: "(laughter)", start: 0.5, end: 1, type: "audio_event" },
        ],
      },
      "words.json",
    );

    expect(words).toEqual([
      { text: "Hi.", start: 0.1, end: 0.4, speaker: "a", isEvent: false },
      { text: "(laughter)", start: 0.5, end: 1, isEvent: true },
    ]);
  });

  it("should read words held by segments", () => {
    const words = parseWords(
      {
        segments: [
          { words: [{ word: " one", start: 0, end: 0.2 }] },
          { words: [{ word: " two", start: 0.3, end: 0.5 }] },
        ],
      },
      "words.json",
    );

    expect(words.map(({ text }) => text)).toEqual(["one", "two"]);
  });

  it("should place a number the aligner left untimed between its neighbors", () => {
    const words = parseWords(
      {
        segments: [
          {
            words: [
              { word: "in", start: 1, end: 1.2 },
              { word: "2014" },
              { word: "we", start: 2, end: 2.1 },
            ],
          },
        ],
      },
      "words.json",
    );

    expect(words[1]).toMatchObject({ text: "2014", start: 1.2, end: 2 });
  });

  it("should refuse a transcript without word times", () => {
    expect(() => parseWords({ text: "Hi." }, "words.json")).toThrow(
      "words.json holds no word times",
    );
    expect(() =>
      parseWords({ words: [{ text: "Hi.", start: 0.4 }] }, "words.json"),
    ).toThrow('word 0 ("Hi.") has no usable times');
  });
});

describe("fn:groupPhrases", () => {
  it("should break at a silence and at a change of speaker", () => {
    const word = (text: string, start: number, speaker: string) => ({
      text,
      start,
      end: start + 0.2,
      speaker,
      isEvent: false,
    });

    const phrases = groupPhrases([
      word("so", 0, "a"),
      word("yes", 0.3, "a"),
      word("then", 1, "a"),
      word("no", 1.3, "b"),
    ]);

    expect(
      phrases.map(({ start, words }) => [start, words.map(({ text }) => text)]),
    ).toEqual([
      [0, ["so", "yes"]],
      [1, ["then"]],
      [1.3, ["no"]],
    ]);
  });
});
