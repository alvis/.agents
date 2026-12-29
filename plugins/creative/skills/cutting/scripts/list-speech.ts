#!/usr/bin/env bun
import { groupPhrases, normalizeWord, readWords } from "./words.ts";

import type { Phrase, Word } from "./words.ts";

const HELP = `usage: bun run list-speech.ts <words.json>

Prints a recording as one line per phrase, with the seconds to copy into a cut list, the silences between phrases,
and what a first pass usually removes: hesitation sounds, words said twice in a row, and lines that open like another line,
which are probably takes of it. It marks and never decides.

words.json is the transcript as the speech recognizer wrote it, with word times.`;

/** sounds that carry no meaning in any sentence; words such as "like" or "so" can, so they are left to the editor */
const HESITATIONS = new Set([
  "ah",
  "eh",
  "er",
  "erm",
  "hm",
  "hmm",
  "mhm",
  "mm",
  "uh",
  "uhm",
  "um",
  "umm",
]);

/** words two lines must share at their start to count as takes of one line; fewer match every "so the" */
const OPENING_WORDS = 3;

/** longest stumble looked for, in words; people restart a phrase, not a whole sentence, without a pause */
const STUMBLE_WORDS = 4;

/**
 * writes a transcript as lines an editor can choose from.
 * @param words words in order
 * @returns one line per phrase, silences between them
 */
export function listSpeech(words: readonly Word[]): string {
  const phrases = groupPhrases(words);
  const openings = phrases.map(readOpening);
  return phrases
    .flatMap((phrase, index) => {
      const previous = phrases[index - 1];
      const silence = previous ? phrase.start - previous.end : 0;
      const others = phrases.filter(
        (_, other) =>
          other !== index &&
          openings[index] !== undefined &&
          openings[other] === openings[index],
      );
      const [first] = phrase.words;
      return [
        ...(silence > 0 ? [`        ${silence.toFixed(2)} silent`] : []),
        [
          `${formatSeconds(phrase.start)} ${formatSeconds(phrase.end)} `,
          ...(first?.speaker ? [`${first.speaker}:`] : []),
          describePhrase(phrase),
          ...(others.length > 0
            ? [
                `<opens like ${others.map(({ start }) => start.toFixed(2)).join(", ")}>`,
              ]
            : []),
        ].join(" "),
      ];
    })
    .join("\n");
}

/**
 * writes out a phrase with its removable parts in braces.
 * @param phrase words spoken in one go
 * @returns the text
 */
function describePhrase({ words }: Phrase): string {
  const heard = words.map(normalizeWord);
  const stumbles = heard.map((_, index) => measureStumble(heard, index));
  return words
    .map((word, index) => {
      const times = `${word.start.toFixed(2)}-${word.end.toFixed(2)}`;
      if (word.isEvent) return `(${word.text.replace(/[()]/g, "")} ${times})`;
      if (HESITATIONS.has(heard[index] ?? "")) return `{${word.text} ${times}}`;
      const length = stumbles[index] ?? 0;
      const isInsideStumble = stumbles
        .slice(Math.max(0, index - STUMBLE_WORDS), index)
        .some((earlier, offset, list) => earlier > list.length - offset);
      if (length === 0 || isInsideStumble) return word.text;
      return `{again: ${times.split("-")[0]}-${words[index + length - 1]?.end.toFixed(2)}} ${word.text}`;
    })
    .join(" ");
}

/**
 * measures how many words from here on are said again at once.
 * @param heard words of a phrase, comparable
 * @param index word to start from
 * @returns length of the longest immediate repeat, 0 without one
 */
function measureStumble(heard: readonly string[], index: number): number {
  return (
    Array.from(
      { length: STUMBLE_WORDS },
      (_, step) => STUMBLE_WORDS - step,
    ).find(
      (length) =>
        index + 2 * length <= heard.length &&
        heard
          .slice(index, index + length)
          .every(
            (word, offset) =>
              word !== "" && word === heard[index + length + offset],
          ),
    ) ?? 0
  );
}

/**
 * reads the words a retake would start with again.
 * @param phrase words spoken in one go
 * @returns its first meaningful words, undefined when it has too few to compare
 */
function readOpening({ words }: Phrase): string | undefined {
  const opening = words
    .filter(({ isEvent }) => !isEvent)
    .map(normalizeWord)
    .filter((word) => word !== "" && !HESITATIONS.has(word))
    .slice(0, OPENING_WORDS);
  return opening.length === OPENING_WORDS ? opening.join(" ") : undefined;
}

/**
 * writes seconds in a column.
 * @param seconds time in the recording
 * @returns the time to a hundredth, padded for recordings of up to an hour
 */
function formatSeconds(seconds: number): string {
  return seconds.toFixed(2).padStart(7);
}

if (import.meta.main) {
  const [path, ...rest] = process.argv.slice(2);
  if (path === "--help") {
    console.log(HELP);
    process.exit(0);
  }
  if (!path || path.startsWith("-") || rest.length > 0) {
    console.error(HELP);
    process.exit(2);
  }
  try {
    console.log(listSpeech(readWords(path)));
  } catch (error) {
    console.error(`cannot list ${path}: ${(error as Error).message}`);
    process.exit(2);
  }
}
