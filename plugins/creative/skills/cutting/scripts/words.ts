import { readFileSync } from "node:fs";

/** one heard item of a transcript, timed in seconds of the recording */
export interface Word {
  /** what was heard, punctuation included */
  readonly text: string;
  /** second at which it starts */
  readonly start: number;
  /** second at which it ends */
  readonly end: number;
  /** who said it, when the transcript tells speakers apart */
  readonly speaker?: string;
  /** true for a laugh, applause, or another sound that is not a word */
  readonly isEvent: boolean;
}

/** words spoken without a break worth cutting at */
export interface Phrase {
  /** second at which the first word starts */
  readonly start: number;
  /** second at which the last word ends */
  readonly end: number;
  /** its words in order */
  readonly words: readonly Word[];
}

/** silence that ends a phrase: from here on a cut lands in clean room sound even when word times are off by 0.1 s */
export const PHRASE_GAP_SECONDS = 0.4;

/**
 * reads a transcript file.
 * @param path JSON file with word times
 * @returns its words in order
 */
export function readWords(path: string): Word[] {
  return parseWords(JSON.parse(readFileSync(path, "utf8")), path);
}

/**
 * accepts the word lists common speech recognizers write: a top-level `words` list, or `segments` that each hold one.
 * @param data parsed JSON
 * @param at file name for the error
 * @returns the words in order, without the spacing entries some recognizers add
 * @throws {Error} when the file holds no word times or one is broken
 */
export function parseWords(data: unknown, at: string): Word[] {
  const { words, segments } = (data ?? {}) as Record<string, unknown>;
  const entries = Array.isArray(words)
    ? words
    : Array.isArray(segments)
      ? segments.flatMap(
          (segment: { words?: unknown[] } | null) => segment?.words ?? [],
        )
      : [];
  const spoken = (entries as Array<Record<string, unknown>>).filter(
    ({ type }) => type !== "spacing",
  );
  const heard = spoken.map((entry, index): Word => {
    const { type, speaker_id: speaker } = entry;
    const text = String(entry.text ?? entry.word ?? "").trim();
    // aligners leave numbers and symbols without any time; they were spoken between their neighbors
    const isUntimed = entry.start === undefined && entry.end === undefined;
    const before = spoken[index - 1]?.end;
    const after = spoken[index + 1]?.start;
    const start = isUntimed ? (before ?? after) : entry.start;
    const end = isUntimed ? (after ?? before) : entry.end;
    if (typeof start !== "number" || typeof end !== "number" || !(end >= start))
      throw new Error(`${at}: word ${index} ("${text}") has no usable times`);
    return {
      text,
      start,
      end,
      speaker: typeof speaker === "string" ? speaker : undefined,
      isEvent: type === "audio_event",
    };
  });
  if (heard.length === 0)
    throw new Error(
      `${at} holds no word times; transcribe again with word timestamps on`,
    );
  return heard.toSorted((a, b) => a.start - b.start);
}

/**
 * groups words into phrases, broken at silences and speaker changes.
 * @param words words in order
 * @returns the phrases in order
 */
export function groupPhrases(words: readonly Word[]): Phrase[] {
  return words
    .reduce<Word[][]>((groups, word) => {
      const group = groups.at(-1);
      const last = group?.at(-1);
      const isSamePhrase =
        last !== undefined &&
        word.start - last.end < PHRASE_GAP_SECONDS &&
        word.speaker === last.speaker;
      return isSamePhrase
        ? [...groups.slice(0, -1), [...(group ?? []), word]]
        : [...groups, [word]];
    }, [])
    .map((group) => ({
      start: Math.min(...group.map(({ start }) => start)),
      end: Math.max(...group.map(({ end }) => end)),
      words: group,
    }));
}

/**
 * reduces a word to what makes two takes of a line comparable.
 * @param word heard word
 * @returns its letters and digits in lower case
 */
export function normalizeWord(word: Word): string {
  return word.text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
}
