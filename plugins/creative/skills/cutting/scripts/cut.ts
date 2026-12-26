import type { Word } from "./words.ts";

/** part of the picture that fills the screen */
export interface Framing {
  /** 1 shows as much of the source as the delivered shape allows; 2 shows half its width */
  readonly scale?: number;
  /** center from 0 (left) to 1 (right); held back so that the edge of the source never shows */
  readonly x?: number;
  /** center from 0 (top) to 1 (bottom) */
  readonly y?: number;
}

/** an eased change to another framing */
export interface Move extends Framing {
  /** seconds after the clip or cover starts */
  readonly at: number;
  /** seconds the change takes */
  readonly over?: number;
}

/** one recording */
export interface Source {
  /** video or audio file, relative to the cut list */
  readonly file: string;
  /** cleaned or separately recorded sound whose second 0 is the file's second 0 */
  readonly sound?: string;
  /** transcript with word times in the file's seconds */
  readonly words?: string;
}

/** a stretch of a recording whose sound carries the piece */
export interface Clip {
  /** name that covers and notes refer to */
  readonly id: string;
  /** name of the recording */
  readonly source: string;
  /** second of the recording at which it starts */
  readonly in: number;
  /** second of the recording at which it ends */
  readonly out: number;
  /** change of loudness in dB, to match it to its neighbors */
  readonly gain?: number;
  /** framing it starts with */
  readonly framing?: Framing;
  /** later changes of framing */
  readonly moves?: readonly Move[];
}

/** a silent picture laid over the clips while their sound goes on */
export interface Cover {
  /** name of the recording */
  readonly source: string;
  /** second of the recording at which it starts */
  readonly in: number;
  /** id of the clip it is placed by, so that it follows when earlier clips change */
  readonly over: string;
  /** seconds from that clip's start; negative to begin under the clip before it */
  readonly start: number;
  /** seconds it stays on screen */
  readonly length: number;
  /** 2 plays twice as fast, 0 holds the first picture still */
  readonly speed?: number;
  /** words drawn at the top for as long as it shows, such as "Wait shortened" */
  readonly label?: string;
  /** framing it starts with */
  readonly framing?: Framing;
  /** later changes of framing */
  readonly moves?: readonly Move[];
}

/** a whole edit */
export interface Cut {
  /** pictures a second: a number, or a fraction such as "30000/1001" */
  readonly fps: number | string;
  /** delivered width and height in pixels */
  readonly size: readonly [number, number];
  /** recordings by name */
  readonly sources: Readonly<Record<string, Source>>;
  /** what is heard, in order */
  readonly clips: readonly Clip[];
  /** what is shown instead of the speaker */
  readonly covers?: readonly Cover[];
}

/** what a recording turned out to hold */
export interface Media {
  /** seconds it lasts */
  readonly duration: number;
  /** size of the picture as it is shown, undefined for sound alone */
  readonly size?: readonly [number, number];
  /** whether sound can be heard from it or from its replacement */
  readonly hasSound: boolean;
}

/** a clip on the finished timeline */
export interface PlacedClip {
  readonly clip: Clip;
  /** first picture of the finished cut that belongs to it */
  readonly first: number;
  /** pictures it lasts */
  readonly count: number;
}

/** an unbroken picture on the finished timeline */
export interface Shot {
  /** clip or cover it shows */
  readonly from: Clip | Cover;
  /** first picture of the finished cut */
  readonly first: number;
  /** pictures it lasts */
  readonly count: number;
  /** seconds of the clip or cover that passed before it, as when a cover ends inside a clip */
  readonly elapsed: number;
}

/** an edit measured out in pictures */
export interface Timeline {
  /** pictures a second */
  readonly fps: number;
  /** pictures in the finished cut */
  readonly count: number;
  readonly clips: readonly PlacedClip[];
  readonly shots: readonly Shot[];
}

/** region of the source in pixels; its height follows from the delivered shape */
export interface Region {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** something a viewer may notice as a mistake */
export interface Finding {
  readonly check:
    "word" | "sound" | "level" | "flash" | "jump" | "soft" | "silent";
  /** second of the finished cut */
  readonly at: number;
  readonly message: string;
}

/** two seconds of one recording, seen in one framing */
export interface Comparison {
  readonly source: string;
  readonly framing: Framing;
  readonly before: number;
  readonly after: number;
}

/** a line of captions on the finished timeline */
export interface Caption {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** seconds a move takes when it does not say: long enough to follow, short enough not to wait for */
export const MOVE_SECONDS = 0.6;

export const LIMITS = {
  /** seconds; a shorter picture reads as a glitch, not as a shot */
  flash: 0.5,
  /** ratio of sizes; two views of one speaker closer than this look like a bump instead of a second angle */
  jump: 1.15,
  /** delivered pixels per recorded pixel; beyond it a face turns visibly soft beside its own unenlarged picture */
  soft: 1.25,
  /** seconds a cut may reach into a word; transcripts are rarely more exact */
  word: 0.03,
} as const;

/** how captions are broken up, after the subtitle guides of large broadcasters and streaming services */
export const CAPTIONS = {
  /** characters on a line; longer lines force the eyes to travel */
  line: 42,
  /** lines at once; a third covers the picture */
  lines: 2,
  /** seconds; a shorter one is gone before it is read */
  shortest: 0.8,
  /** seconds it may stay after the last word */
  linger: 0.5,
  /** pictures between two captions, so that the change is seen */
  gap: 2,
  /** characters below which a finished sentence waits for the next one, as in "No tags. No folders." */
  short: 20,
} as const;

/** what dividing a sentence into groups of a few words costs; a group one word short of full costs 1, two short 4 */
const GROUP_COSTS = {
  /** a group ending on a leaning word is worse than one two words short */
  leaning: 6,
  /** a group ending where the sentence pauses is worth being two words short */
  pause: -4,
  /** a leaning word also opens a phrase, which decides between groups that are equally full */
  opening: -1,
} as const;

/** words that lean on the next one, so that no line ends with them */
const LEANING_WORDS = new Set(
  [
    "a an the this that these those every each my your our their his her its",
    "of to in on at for from with by into and or but if because than",
    "i you we they he she who which what when where not no just very",
    "one two three four five six seven eight nine ten twenty thirty forty fifty hundred thousand million billion",
  ].flatMap((words) => words.split(" ")),
);

/** keys every part of a cut list may hold, so that a misspelled one is refused instead of ignored */
const KEYS = {
  cut: ["fps", "size", "sources", "clips", "covers"],
  source: ["file", "sound", "words"],
  clip: ["id", "source", "in", "out", "gain", "framing", "moves"],
  cover: [
    "source",
    "in",
    "over",
    "start",
    "length",
    "speed",
    "label",
    "framing",
    "moves",
  ],
  framing: ["scale", "x", "y"],
  move: ["at", "over", "scale", "x", "y"],
} as const;

/**
 * checks a cut list from outside, because a wrong key or time would otherwise show only in the finished video.
 * @param data parsed JSON
 * @returns the same data, known to be usable
 * @throws {Error} when a part is missing, misspelled, out of order, or names something that does not exist
 */
export function parseCut(data: unknown): Cut {
  const cut = readRecord(data, "cut list", KEYS.cut);
  readFps(cut.fps);
  const size = readList(cut.size, "size");
  if (size.length !== 2 || size.some((side) => !isEvenPixels(side)))
    throw new Error("size must be [width, height] in even whole pixels");
  const sources = readRecord(cut.sources, "sources");
  for (const [name, source] of Object.entries(sources)) {
    const { file, sound, words } = readRecord(
      source,
      `sources.${name}`,
      KEYS.source,
    );
    for (const [key, path] of Object.entries({ file, sound, words }))
      if (typeof path !== "string" && (key === "file" || path !== undefined))
        throw new Error(`sources.${name}.${key} must be a file name`);
  }

  const clips = readList(cut.clips, "clips");
  if (clips.length === 0) throw new Error("clips is empty: nothing to cut");
  const ids = clips.map((entry, index) => {
    const at = `clips[${index}]`;
    const clip = readRecord(entry, at, KEYS.clip);
    if (typeof clip.id !== "string" || clip.id === "")
      throw new Error(`${at} needs an id`);
    assertSource(clip.source, sources, at);
    const start = readNumber(clip.in, `${at}.in`, 0);
    if (readNumber(clip.out, `${at}.out`, 0) <= start)
      throw new Error(`${at} ("${clip.id}") ends before it starts`);
    if (clip.gain !== undefined) readNumber(clip.gain, `${at}.gain`);
    assertFraming(clip, at);
    return clip.id;
  });
  const twice = ids.find((id, index) => ids.indexOf(id) !== index);
  if (twice !== undefined) throw new Error(`two clips are called "${twice}"`);

  readList(cut.covers ?? [], "covers").forEach((entry, index) => {
    const at = `covers[${index}]`;
    const cover = readRecord(entry, at, KEYS.cover);
    assertSource(cover.source, sources, at);
    if (!ids.includes(cover.over as string))
      throw new Error(
        `${at}.over names no clip: ${JSON.stringify(cover.over)}`,
      );
    readNumber(cover.in, `${at}.in`, 0);
    readNumber(cover.start, `${at}.start`);
    readNumber(cover.length, `${at}.length`, Number.MIN_VALUE);
    if (cover.speed !== undefined) readNumber(cover.speed, `${at}.speed`, 0);
    // braces and backslashes are commands in the subtitle format labels are drawn with
    if (cover.label !== undefined && !/^[^{}\\\n]+$/.test(String(cover.label)))
      throw new Error(
        `${at}.label must be one line without braces or backslashes`,
      );
    assertFraming(cover, at);
  });
  return data as Cut;
}

/**
 * measures an edit out in whole pictures, so that sound and picture cannot drift apart.
 * @param cut checked cut list
 * @returns the timeline
 * @throws {Error} when covers overlap or leave the cut
 */
export function layOut(cut: Cut): Timeline {
  const fps = readFps(cut.fps);
  const clips = cut.clips.reduce<PlacedClip[]>((placed, clip) => {
    const last = placed.at(-1);
    const first = last ? last.first + last.count : 0;
    const count = Math.round((clip.out - clip.in) * fps);
    if (count < 1)
      throw new Error(`clip "${clip.id}" is shorter than one picture`);
    return [...placed, { clip, first, count }];
  }, []);
  const count = clips.reduce((sum, clip) => sum + clip.count, 0);

  // the single picture between two edges meant to meet comes from rounding, and would flash
  const joins = [...clips.map(({ first }) => first), count];
  const snap = (picture: number, edges: readonly number[]): number =>
    edges.find((edge) => Math.abs(edge - picture) === 1) ?? picture;
  const covers = (cut.covers ?? [])
    .map((cover, index) => {
      const anchor = clips.find(({ clip }) => clip.id === cover.over);
      const place = (seconds: number): number =>
        snap((anchor?.first ?? 0) + Math.round(seconds * fps), joins);
      const first = place(cover.start);
      const end = Math.max(first + 1, place(cover.start + cover.length));
      if (first < 0 || end > count)
        throw new Error(
          `covers[${index}] runs from ${(first / fps).toFixed(2)} to ${(end / fps).toFixed(2)} s, but the cut lasts from 0 to ${(count / fps).toFixed(2)} s`,
        );
      return { from: cover, first, end, index };
    })
    .toSorted((a, b) => a.first - b.first)
    .map(({ end, ...cover }, position, all) => ({
      ...cover,
      count: snap(end, [all[position + 1]?.first ?? end]) - cover.first,
      elapsed: 0,
    }));
  covers.forEach((cover, position) => {
    const next = covers[position + 1];
    if (next && cover.first + cover.count > next.first)
      throw new Error(
        `covers[${cover.index}] and covers[${next.index}] overlap at ${(next.first / fps).toFixed(2)} s`,
      );
  });

  const bare = clips.flatMap(({ clip, first, count: pictures }): Shot[] => {
    const end = first + pictures;
    const hidden = covers.filter(
      (cover) => cover.first < end && cover.first + cover.count > first,
    );
    const starts = [first, ...hidden.map((cover) => cover.first + cover.count)];
    const ends = [...hidden.map((cover) => cover.first), end];
    return starts.flatMap((start, index) => {
      const stop = ends[index] ?? end;
      return stop > start
        ? [
            {
              from: clip,
              first: start,
              count: stop - start,
              elapsed: (start - first) / fps,
            },
          ]
        : [];
    });
  });
  const shots = [
    ...bare,
    ...covers.map(({ from, first, count: pictures, elapsed }): Shot => ({
      from,
      first,
      count: pictures,
      elapsed,
    })),
  ].toSorted((a, b) => a.first - b.first);
  return { fps, count, clips, shots };
}

/**
 * looks for what a viewer would take for a mistake.
 * @param cut checked cut list
 * @param timeline the same cut, laid out
 * @param media what each recording holds
 * @param words heard words of each recording that has a transcript
 * @param isStill tells whether a recording looks the same at two of its seconds
 * @returns findings in order of time
 */
export function findFaults(
  cut: Cut,
  timeline: Timeline,
  media: Readonly<Record<string, Media>>,
  words: Readonly<Record<string, readonly Word[]>>,
  isStill: (comparison: Comparison) => boolean,
): Finding[] {
  const { fps, clips, shots } = timeline;
  const clipped = clips.flatMap(({ clip, first, count }): Finding[] =>
    (["in", "out"] as const).flatMap((edge) => {
      const second = clip[edge];
      const word = words[clip.source]?.find(
        ({ start, end, isEvent }) =>
          !isEvent &&
          start + LIMITS.word < second &&
          second < end - LIMITS.word,
      );
      return word
        ? [
            {
              check: "word" as const,
              at: (edge === "in" ? first : first + count) / fps,
              message: `"${clip.id}" ${edge} ${second.toFixed(2)} cuts through "${word.text}" (${word.start.toFixed(2)}-${word.end.toFixed(2)})`,
            },
          ]
        : [];
    }),
  );
  const silent = clips
    .filter(({ clip }) => !media[clip.source]?.hasSound)
    .map(({ clip, first }): Finding => ({
      check: "silent",
      at: first / fps,
      message: `"${clip.id}" has no sound: ${clip.source} was recorded without any`,
    }));
  const runs = shots.reduce<Shot[]>((joined, shot, index) => {
    const before = shots[index - 1];
    const run = joined.at(-1);
    return before && run && isOneShot(before, shot, fps)
      ? [...joined.slice(0, -1), { ...run, count: run.count + shot.count }]
      : [...joined, shot];
  }, []);
  const flashes = runs
    .filter(({ count }) => runs.length > 1 && count / fps < LIMITS.flash)
    .map(({ from, first, count }): Finding => ({
      check: "flash",
      at: first / fps,
      message: `${describeShot(from)} shows for only ${(count / fps).toFixed(2)} s`,
    }));
  const jumps = shots.flatMap((shot, index): Finding[] => {
    const before = shots[index - 1];
    return before &&
      isBareJump(before, shot, fps) &&
      // a wait cut out of a screen that rests is invisible, as long as the framing rests too
      !(
        isSameFraming(before, shot, fps) &&
        isStill({
          source: shot.from.source,
          framing: readFraming(shot, 0),
          before: locateMoment(before, before.count - 1, fps),
          // one picture early, because the change that ends the wait may open the shot
          after: Math.max(0, locateMoment(shot, -1, fps)),
        })
      )
      ? [
          {
            check: "jump",
            at: shot.first / fps,
            message: `${describeShot(before.from)} and ${describeShot(shot.from)} show ${shot.from.source} at nearly the same size with time missing between them`,
          },
        ]
      : [];
  });
  const softs = shots.flatMap(({ from, first }): Finding[] => {
    const size = media[from.source]?.size;
    if (!size) return [];
    const narrowest = Math.min(
      ...listFramings(from).map(
        (framing) => locateRegion(framing, size, cut.size).width,
      ),
    );
    const enlargement = cut.size[0] / narrowest;
    return enlargement > LIMITS.soft
      ? [
          {
            check: "soft",
            at: first / fps,
            message: `${describeShot(from)} is enlarged ${enlargement.toFixed(2)} times beyond what was recorded`,
          },
        ]
      : [];
  });
  return [...clipped, ...silent, ...flashes, ...jumps, ...softs].toSorted(
    (a, b) => a.at - b.at,
  );
}

/**
 * finds the part of the source a framing shows, in the delivered shape.
 * @param framing what to fill the screen with
 * @param source size of the recording
 * @param delivered size of the finished cut
 * @returns the region, never reaching past the source
 */
export function locateRegion(
  framing: Framing,
  source: readonly [number, number],
  delivered: readonly [number, number],
): Region {
  const { scale = 1, x = 0.5, y = 0.5 } = framing;
  const shape = delivered[0] / delivered[1];
  const width = Math.min(source[0], source[1] * shape) / scale;
  const height = width / shape;
  const hold = (center: number, side: number, whole: number): number =>
    Math.min(Math.max(center * whole - side / 2, 0), whole - side);
  return {
    left: hold(x, width, source[0]),
    top: hold(y, height, source[1]),
    width,
    height,
  };
}

/**
 * finds the words a clip plays.
 * @param clip clip of the cut
 * @param words words of its recording
 * @returns words whose middle lies inside the clip
 */
export function selectWords(clip: Clip, words: readonly Word[]): Word[] {
  return words.filter(({ start, end }) => {
    const middle = (start + end) / 2;
    return middle >= clip.in && middle < clip.out;
  });
}

/**
 * writes what a clip plays, with the words it cuts through marked.
 * @param clip clip of the cut
 * @param words words of its recording
 * @returns the text; a word heard only in part stands between tildes
 */
export function writeHeard(clip: Clip, words: readonly Word[]): string {
  return words
    .filter(
      ({ start, end }) =>
        end - LIMITS.word > clip.in && start + LIMITS.word < clip.out,
    )
    .map(({ text, start, end }) =>
      start + LIMITS.word < clip.in || end - LIMITS.word > clip.out
        ? `~${text}~`
        : text,
    )
    .join(" ");
}

/**
 * writes captions for the finished timeline from the words of each recording.
 * @param timeline laid-out cut
 * @param words heard words of each recording that has a transcript
 * @param most largest number of words in one caption, for groups that follow the voice
 * @returns captions in order
 */
export function writeCaptions(
  timeline: Timeline,
  words: Readonly<Record<string, readonly Word[]>>,
  most: number = Infinity,
): Caption[] {
  const { fps, count } = timeline;
  const heard = timeline.clips.flatMap(({ clip, first }) =>
    selectWords(clip, words[clip.source] ?? [])
      .filter(({ isEvent }) => !isEvent)
      .map(({ text, start, end }) => ({
        text,
        start: Math.max(first / fps + start - clip.in, 0),
        end: first / fps + end - clip.in,
      })),
  );
  const isGrouped = Number.isFinite(most);
  const sentences = heard.reduce<Array<typeof heard>>((all, word) => {
    const group = all.at(-1);
    const last = group?.at(-1);
    const isNext =
      group === undefined ||
      last === undefined ||
      (/[.!?…]["”’)]?$/.test(last.text) &&
        (isGrouped ||
          group.map(({ text }) => text).join(" ").length > CAPTIONS.short)) ||
      word.start - last.end > CAPTIONS.linger ||
      (!isGrouped && !isFitting([...group, word]));
    return isNext ? [...all, [word]] : [...all.slice(0, -1), [...group, word]];
  }, []);
  const groups = isGrouped
    ? sentences.flatMap((sentence) => divideWords(sentence, most))
    : sentences;
  return groups.map((group, index) => {
    const start = group[0]?.start ?? 0;
    const spoken = group.at(-1)?.end ?? start;
    const next = groups[index + 1]?.[0]?.start;
    const limit = next === undefined ? count / fps : next - CAPTIONS.gap / fps;
    return {
      start,
      end: Math.max(
        Math.min(
          Math.max(spoken + CAPTIONS.linger, start + CAPTIONS.shortest),
          limit,
        ),
        start + 1 / fps,
      ),
      text: breakLines(group.map(({ text }) => text)).join("\n"),
    };
  });
}

/**
 * writes captions as a SubRip file.
 * @param captions captions in order
 * @returns the file's text
 */
export function formatSubRip(captions: readonly Caption[]): string {
  const stamp = (seconds: number): string => {
    const milliseconds = Math.round(seconds * 1000);
    const part = (unit: number, base: number, digits: number): string =>
      String(Math.floor(milliseconds / unit) % base).padStart(digits, "0");
    return `${part(3_600_000, 100, 2)}:${part(60_000, 60, 2)}:${part(1000, 60, 2)},${part(1, 1000, 3)}`;
  };
  return captions
    .map(
      ({ start, end, text }, index) =>
        `${index + 1}\n${stamp(start)} --> ${stamp(end)}\n${text}\n`,
    )
    .join("\n");
}

/**
 * writes the labels of covers as a subtitle file that draws them at the top.
 * @param timeline laid-out cut
 * @param size delivered size, which the measures below are parts of
 * @returns the file's text, undefined when no cover has a label
 */
export function formatLabels(
  { fps, shots }: Timeline,
  size: Cut["size"],
): string | undefined {
  const labels = shots.reduce<
    Array<{
      readonly text: string;
      readonly first: number;
      readonly end: number;
    }>
  >((all, { from, first, count }) => {
    const text = "label" in from ? from.label : undefined;
    const last = all.at(-1);
    if (!text) return all;
    // covers that carry on with the same label keep it still
    return last?.text === text && last.end === first
      ? [...all.slice(0, -1), { ...last, end: first + count }]
      : [...all, { text, first, end: first + count }];
  }, []);
  if (labels.length === 0) return undefined;
  const [width, height] = size;
  const font = Math.round(Math.min(width, height) * 0.045);
  const padding = Math.round(font / 3);
  // the apps cover about the top 260 of 1920 pixels of an upright video
  const margin = Math.round(height * (height > width ? 0.15 : 0.05));
  const stamp = (picture: number): string => {
    const hundredths = Math.round((picture / fps) * 100);
    const minutes = String(Math.floor(hundredths / 6000) % 60).padStart(2, "0");
    const seconds = ((hundredths % 6000) / 100).toFixed(2).padStart(5, "0");
    return `${Math.floor(hundredths / 360_000)}:${minutes}:${seconds}`;
  };
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV",
    // a border style of 3 is a box, readable on a light screen and on a dark one
    `Style: Label,Arial,${font},&H00FFFFFF,&H00202020,&H00202020,-1,3,${padding},0,8,${margin},${margin},${margin}`,
    "",
    "[Events]",
    "Format: Start, End, Style, Text",
    ...labels.map(
      ({ text, first, end }) =>
        `Dialogue: ${stamp(first)},${stamp(end)},Label,${text}`,
    ),
    "",
  ].join("\n");
}

/**
 * reads the frame rate.
 * @param value number or fraction
 * @returns pictures a second
 * @throws {Error} when it is neither, or a rounded broadcast rate
 */
export function readFps(value: unknown): number {
  const [over, under = "1", ...rest] = String(value).split("/");
  const fps = Number(over) / Number(under);
  if (rest.length > 0 || !Number.isFinite(fps) || fps <= 0)
    throw new Error(
      `fps must be a number or a fraction: ${JSON.stringify(value)}`,
    );
  // 29.97 is a name for 30000/1001; taken literally it drifts from the recording
  if (under === "1" && !Number.isInteger(fps))
    throw new Error(
      `write fps ${fps} as a fraction, such as ${Math.ceil(fps) * 1000}/1001`,
    );
  return fps;
}

/**
 * names a shot for a finding.
 * @param from clip or cover
 * @returns words that find it in the cut list
 */
export function describeShot(from: Clip | Cover): string {
  return "id" in from
    ? `"${from.id}"`
    : `the ${from.source} cover over "${from.over}"`;
}

/**
 * lists every framing a clip or cover rests in.
 * @param from clip or cover
 * @returns the first framing and the end of each move
 */
export function listFramings(from: Clip | Cover): Framing[] {
  return [from.framing ?? {}, ...(from.moves ?? [])];
}

/**
 * finds the second of the recording that one picture of a shot shows.
 * @param shot shot to read
 * @param picture pictures after the shot starts
 * @param fps pictures a second
 * @returns second of the recording
 */
function locateMoment(
  { from, elapsed }: Shot,
  picture: number,
  fps: number,
): number {
  const speed = "speed" in from ? (from.speed ?? 1) : 1;
  return from.in + (elapsed + picture / fps) * speed;
}

/**
 * measures the time missing from a recording between two shots of it.
 * @param before shot that ends at the cut
 * @param after shot that starts there
 * @param fps pictures a second
 * @returns seconds, infinite when they show different recordings
 */
function measureSkip(before: Shot, after: Shot, fps: number): number {
  if (before.from.source !== after.from.source) return Infinity;
  return Math.abs(
    locateMoment(after, 0, fps) - locateMoment(before, before.count, fps),
  );
}

/**
 * tells whether a cut looks like a skip in the recording.
 * @param before shot that ends at the cut
 * @param after shot that starts there
 * @param fps pictures a second
 * @returns true when one recording continues elsewhere at nearly the same size
 */
function isBareJump(before: Shot, after: Shot, fps: number): boolean {
  const skip = measureSkip(before, after, fps);
  const change =
    readFraming(before, before.count / fps).scale / readFraming(after, 0).scale;
  return (
    skip > 1 / fps &&
    Number.isFinite(skip) &&
    Math.max(change, 1 / change) < LIMITS.jump
  );
}

/**
 * tells whether a viewer sees two shots as one, as when only the speed changes.
 * @param before shot that ends at the cut
 * @param after shot that starts there
 * @param fps pictures a second
 * @returns true when nothing is missing and the size stays
 */
function isOneShot(before: Shot, after: Shot, fps: number): boolean {
  return (
    measureSkip(before, after, fps) <= 1 / fps &&
    readFraming(before, before.count / fps).scale ===
      readFraming(after, 0).scale
  );
}

/**
 * tells whether two shots show the same part of the picture where they meet.
 * @param before shot that ends at the cut
 * @param after shot that starts there
 * @param fps pictures a second
 * @returns true when neither size nor place changes
 */
function isSameFraming(before: Shot, after: Shot, fps: number): boolean {
  const old = readFraming(before, before.count / fps);
  const next = readFraming(after, 0);
  return old.scale === next.scale && old.x === next.x && old.y === next.y;
}

/**
 * reads the framing of a shot at one moment, moves counted once they have ended.
 * @param shot shot to read
 * @param seconds seconds after the shot starts
 * @returns its framing, nothing left out
 */
function readFraming(
  { from, elapsed }: Shot,
  seconds: number,
): Required<Framing> {
  const done = (from.moves ?? []).filter(
    ({ at, over = MOVE_SECONDS }) => at + over <= elapsed + seconds,
  );
  const { scale = 1, x = 0.5, y = 0.5 } = done.at(-1) ?? from.framing ?? {};
  return { scale, x, y };
}

/**
 * divides a sentence into groups of a few words, evenly and where it can be divided.
 * @param words words of the sentence
 * @param most largest number of words in a group
 * @returns the groups
 */
function divideWords<T extends Pick<Word, "text">>(
  words: readonly T[],
  most: number,
): T[][] {
  // holds the cheapest way to write the first word, the first two, and so on
  const ways = words.reduce<Array<{ cost: number; groups: T[][] }>>(
    (known, { text }, index) => {
      const end = index + 1;
      const ending =
        end < words.length && isLeaning(text)
          ? GROUP_COSTS.leaning
          : /[,;:]$/.test(text)
            ? GROUP_COSTS.pause
            : 0;
      const [best] = known
        .map((way, start) => ({ way, group: words.slice(start, end) }))
        .filter(
          ({ group }) =>
            group.length === 1 || (group.length <= most && isFitting(group)),
        )
        .map(({ way, group }) => ({
          cost:
            way.cost +
            (most - group.length) ** 2 +
            (isLeaning(group[0]?.text ?? "") ? GROUP_COSTS.opening : 0) +
            ending,
          groups: [...way.groups, group],
        }))
        .toSorted((a, b) => a.cost - b.cost);
      return best ? [...known, best] : known;
    },
    [{ cost: 0, groups: [] }],
  );
  return ways.at(-1)?.groups ?? [];
}

/**
 * tells whether words fit into one caption.
 * @param words words of the caption
 * @returns true when they need no more lines than it may hold
 */
function isFitting(words: ReadonlyArray<Pick<Word, "text">>): boolean {
  return breakLines(words.map(({ text }) => text)).length <= CAPTIONS.lines;
}

/**
 * tells whether a word belongs to the one after it.
 * @param text word as written, with its punctuation
 * @returns true for words such as "the", and for a number that waits for its unit
 */
function isLeaning(text: string): boolean {
  return (
    LEANING_WORDS.has(text.toLowerCase()) || /^\d+(?:[.,]\d+)*$/.test(text)
  );
}

/**
 * breaks words into one line, or into two where the sentence allows it.
 * @param words words of one caption
 * @returns the lines; more than a caption may hold when the words do not fit
 */
function breakLines(words: readonly string[]): string[] {
  const text = words.join(" ");
  if (text.length <= CAPTIONS.line || words.length === 1) return [text];
  const [best] = words
    .slice(1)
    .map((_, index) => {
      const last = words[index] ?? "";
      const upper = words.slice(0, index + 1).join(" ");
      const lower = words.slice(index + 1).join(" ");
      return {
        lines: [upper, lower],
        isBroken: isLeaning(last),
        // counted in characters: a pause in the sentence is worth lines this much less even
        cost:
          Math.abs(upper.length - lower.length) -
          (/[,;:.!?]$/.test(last) ? 15 : 0),
      };
    })
    .filter(
      ({ lines, isBroken }) =>
        !isBroken && lines.every(({ length }) => length <= CAPTIONS.line),
    )
    .toSorted((a, b) => a.cost - b.cost);
  // one line too many tells the caller that the words need another caption
  return best?.lines ?? ["", "", text];
}

/**
 * checks a framing and its moves.
 * @param part clip or cover from outside
 * @param at where it stands, for the error
 * @throws {Error} when a value leaves its range or two moves overlap
 */
function assertFraming(part: Record<string, unknown>, at: string): void {
  const assertValues = (
    { scale, x, y }: Record<string, unknown>,
    where: string,
  ): void => {
    if (scale !== undefined) readNumber(scale, `${where}.scale`, 1);
    if (x !== undefined) readNumber(x, `${where}.x`, 0, 1);
    if (y !== undefined) readNumber(y, `${where}.y`, 0, 1);
  };
  if (part.framing !== undefined)
    assertValues(
      readRecord(part.framing, `${at}.framing`, KEYS.framing),
      `${at}.framing`,
    );
  readList(part.moves ?? [], `${at}.moves`).reduce<number>(
    (ready, entry, index) => {
      const where = `${at}.moves[${index}]`;
      const move = readRecord(entry, where, KEYS.move);
      assertValues(move, where);
      const start = readNumber(move.at, `${where}.at`, 0);
      if (start < ready)
        throw new Error(`${where} starts before the move before it has ended`);
      return (
        start +
        readNumber(move.over ?? MOVE_SECONDS, `${where}.over`, Number.MIN_VALUE)
      );
    },
    0,
  );
}

/**
 * checks that a recording is known.
 * @param name name from outside
 * @param sources known recordings
 * @param at where it stands, for the error
 * @throws {Error} when it is not
 */
function assertSource(
  name: unknown,
  sources: Readonly<Record<string, unknown>>,
  at: string,
): void {
  if (typeof name !== "string" || !Object.hasOwn(sources, name))
    throw new Error(
      `${at}.source is ${JSON.stringify(name)}, but sources holds ${Object.keys(sources).join(", ") || "nothing"}`,
    );
}

/**
 * tells whether a side can be encoded.
 * @param side width or height from outside
 * @returns true for an even whole number of pixels
 */
function isEvenPixels(side: unknown): boolean {
  return (
    Number.isInteger(side) && (side as number) > 0 && (side as number) % 2 === 0
  );
}

/**
 * reads an object with named fields.
 * @param value value from outside
 * @param at where it stands, for the error
 * @param known names it may hold; any when left out
 * @returns the object
 * @throws {Error} when it is anything else or holds another name
 */
function readRecord(
  value: unknown,
  at: string,
  known?: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${at} must be an object`);
  const unknown = Object.keys(value).filter(
    (key) => known && !known.includes(key),
  );
  if (unknown.length > 0)
    throw new Error(
      `${at} has unknown keys: ${unknown.join(", ")}; known: ${known?.join(", ")}`,
    );
  return value as Record<string, unknown>;
}

/**
 * reads a list.
 * @param value value from outside
 * @param at where it stands, for the error
 * @returns the list
 * @throws {Error} when it is anything else
 */
function readList(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${at} must be a list`);
  return value;
}

/**
 * reads a number inside a range.
 * @param value value from outside
 * @param at where it stands, for the error
 * @param least smallest value allowed
 * @param most largest value allowed
 * @returns the number
 * @throws {Error} when it is anything else
 */
function readNumber(
  value: unknown,
  at: string,
  least: number = -Infinity,
  most: number = Infinity,
): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${at} must be a number: ${JSON.stringify(value)}`);
  if (value < least || value > most)
    throw new Error(`${at} is out of range: ${value}`);
  return value;
}
