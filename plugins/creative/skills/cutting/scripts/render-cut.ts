#!/usr/bin/env bun
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  MOVE_SECONDS,
  describeShot,
  findFaults,
  formatLabels,
  formatSubRip,
  layOut,
  listFramings,
  locateRegion,
  parseCut,
  writeCaptions,
  writeHeard,
} from "./cut.ts";
import { MARGIN_SECONDS, findSoundFaults } from "./sound.ts";
import { readWords } from "./words.ts";

import type {
  Comparison,
  Cut,
  Finding,
  Media,
  Region,
  Shot,
  Timeline,
} from "./cut.ts";
import type { Surroundings } from "./sound.ts";
import type { Word } from "./words.ts";

const HELP = `usage: bun run render-cut.ts <cut.json> [options]

Without options it checks the cut list and prints the cut as it will be heard: finished seconds, clip, place in the
recording, and words, a word between tildes being heard only in part. It then lists what a viewer would take for a
mistake. Exits 1 when it lists any, 2 when the cut cannot be made.

  --out <file.mp4>   also render the video, with the joined sound beside it as .wav and captions as .srt when the
                     recordings have transcripts; what was listed does not stop it, and the exit code is 0
  --width <px>       render smaller, for a preview
  --caption-words <n>  write the .srt in groups of at most this many words, divided where the sentence allows it
  --burn <file>      draw these captions (.srt or .ass) into the picture; the file is left as it is
  --strips <dir>     save the pictures around every change of picture in the rendered video, one strip each, and the
                     first and last pictures

cut.json, with files relative to it and all times in seconds:
{
  "fps": 30, "size": [1920, 1080],
  "sources": {
    "cam": { "file": "cam.mp4", "sound": "cam-clean.wav", "words": "cam.words.json" },
    "screen": { "file": "screen.mp4" }
  },
  "clips": [
    { "id": "hook", "source": "cam", "in": 12.42, "out": 15.9, "gain": 2 },
    { "id": "why", "source": "cam", "in": 48.1, "out": 55.3, "framing": { "scale": 1.2, "x": 0.5, "y": 0.4 } }
  ],
  "covers": [
    { "source": "screen", "in": 7, "over": "why", "start": -0.3, "length": 4, "speed": 2,
      "moves": [{ "at": 1, "scale": 2, "x": 0.8, "y": 0.2, "over": 0.6 }] }
  ]
}
clips     what is heard, in order; the picture is the same recording unless a cover hides it
sound     replaces the file's own sound and starts at the same moment
words     transcript with word times in the file's seconds
gain      dB, to match a clip to its neighbors
covers    pictures over the clips, without their sound; start counts from the start of the clip named by over. Times
          are rounded to whole pictures: name the same clip in covers that must meet, and let one start where the
          other ends
speed     of a cover: 2 plays twice as fast, 0 holds its first picture still
label     of a cover: words drawn at the top while it shows, such as "Wait shortened"
framing   scale 1 shows as much of the recording as the delivered shape allows, 2 half its width; x and y are the center
          in the recording, from 0 to 1, held back where its edge would show
moves     eased changes to another framing, at seconds after the clip or cover starts`;

const SAMPLE_RATE = 48_000;

const CHANNELS = 2;

/** half of the crossfade at a join: hides the click and the step in room sound, yet ends before a neighboring word */
const HALF_FADE_SAMPLES = SAMPLE_RATE / 100;

/** longest time a recording may hold one picture: a cut inside a longer hold shows a later moment, out of step with the sound */
const LONGEST_HOLD_SECONDS = 0.1;

/** transfer curves of HDR recordings, which look gray when treated as ordinary video */
const HDR_CURVES = ["arib-std-b67", "smpte2084"];

/** width at which two pictures are compared: narrow enough to average grain away, wide enough to keep a cursor */
const COMPARED_WIDTH = 480;

/** largest change of one compared point, of 255, that compression alone makes */
const NOISE = 16;

/** pictures shown on each side of a change: enough to see a flash or a jump of the head */
const STRIP_SIDE = 3;

/** what one recording holds, with what only rendering needs */
interface Probed extends Media {
  /** pictures a second, undefined for sound alone */
  readonly fps?: number;
  /** name of the color matrix ffmpeg should read it with */
  readonly matrix: string;
  /** whether its sound has a single channel */
  readonly isMono: boolean;
}

/** what a shot needs to know of its recording */
export interface ShotSource extends Pick<Probed, "matrix"> {
  /** size of the recorded picture */
  readonly size: readonly [number, number];
  /** seconds between where reading starts and where the shot starts */
  readonly lead: number;
}

/** the parts of ffprobe's report that are used */
interface ProbeOutput {
  readonly format: { readonly duration?: string };
  readonly streams: ReadonlyArray<{
    readonly codec_type: string;
    readonly channels?: number;
    readonly width: number;
    readonly height: number;
    /** average rate as a fraction */
    readonly avg_frame_rate: string;
    readonly color_space?: string;
    readonly color_transfer?: string;
    readonly disposition?: { readonly attached_pic?: number };
    readonly side_data_list?: ReadonlyArray<{ readonly rotation?: number }>;
  }>;
}

/** a cut list with everything it points to */
interface Project {
  readonly cut: Cut;
  readonly timeline: Timeline;
  /** absolute path of each picture, and of the sound that goes with it */
  readonly files: Readonly<Record<string, { picture: string; sound: string }>>;
  readonly media: Readonly<Record<string, Probed>>;
  readonly words: Readonly<Record<string, readonly Word[]>>;
}

/**
 * joins clips without clicks, by letting each start under the end of the one before it.
 * @param lengths samples each clip lasts on the finished timeline
 * @param readSamples reads interleaved samples of a clip, from half a fade before it to half a fade after it
 * @param writeSamples receives the joined sound piece by piece
 */
export function joinSound(
  lengths: readonly number[],
  readSamples: (index: number) => Float32Array,
  writeSamples: (samples: Float32Array) => void,
): void {
  const fade = 2 * HALF_FADE_SAMPLES;
  lengths.reduce<Float32Array>((tail, length, index) => {
    const samples = readSamples(index);
    const isFirst = index === 0;
    const isLast = index === lengths.length - 1;
    const total = length + fade;
    // the outer edges fade inside the cut, because nothing lies beyond them
    const head = isFirst ? HALF_FADE_SAMPLES : 0;
    const end = isLast ? length + HALF_FADE_SAMPLES : total;
    const mixed = samples.map((sample, position) => {
      const frame = Math.floor(position / CHANNELS);
      const rise = Math.min(Math.max((frame - head) / fade, 0), 1);
      const fall = Math.min(Math.max((end - frame) / fade, 0), 1);
      return (
        sample *
          Math.sin((rise * Math.PI) / 2) *
          Math.sin((fall * Math.PI) / 2) +
        (tail[position] ?? 0)
      );
    });
    writeSamples(
      mixed.slice(head * CHANNELS, (isLast ? end : length) * CHANNELS),
    );
    return mixed.slice(length * CHANNELS);
  }, new Float32Array(0));
}

/**
 * writes the ffmpeg filters that turn a recording into one shot.
 * @param shot shot of the laid-out cut
 * @param source size and color matrix of the recording, and the seconds it is read before the shot starts
 * @param target delivered size and frame rate
 * @returns filter chain
 */
export function writeShotFilters(
  shot: Shot,
  source: ShotSource,
  target: Pick<Cut, "size" | "fps">,
): string {
  const { from, elapsed } = shot;
  const speed = "speed" in from ? (from.speed ?? 1) : 1;
  const [width, height] = target.size;
  const regions = listFramings(from).map((framing) =>
    locateRegion(framing, source.size, target.size),
  );
  return [
    // a speed of 0 holds the first picture for as long as the shot lasts
    ...(speed === 0
      ? ["trim=end_frame=1", "setpts=0", "tpad=stop=-1:stop_mode=clone"]
      : [`setpts=(PTS-${source.lead}/TB)/${speed}`]),
    `fps=${target.fps}:start_time=0`,
    // holds the last picture when a recording ends a few pictures early
    "tpad=stop=-1:stop_mode=clone",
    regions.length > 1
      ? writeMove(shot, regions, `on/(${target.fps})+${elapsed}`)
      : writeCrop(regions[0], source.size),
    `scale=${width}:${height}:flags=lanczos:in_color_matrix=${source.matrix}:out_color_matrix=bt709:out_range=tv`,
    "setsar=1",
    "format=yuv420p",
  ]
    .filter((filter) => filter !== "")
    .join(",");
}

/**
 * writes a still crop.
 * @param region part of the source to keep
 * @param source size of the recording
 * @returns filter, empty when the whole source is kept
 */
function writeCrop(
  region: Region | undefined,
  source: readonly [number, number],
): string {
  if (!region) return "";
  const [width, height] = [Math.round(region.width), Math.round(region.height)];
  return width === source[0] && height === source[1]
    ? ""
    : `crop=${width}:${height}:${Math.round(region.left)}:${Math.round(region.top)}:exact=1`;
}

/**
 * writes a crop that glides between regions; `perspective` places it between pixels, where `crop` would shake.
 * @param shot shot whose clip or cover holds the moves
 * @param regions region before the first move, then after each move
 * @param now ffmpeg expression for the seconds since the clip or cover started
 * @returns filter
 */
function writeMove(
  { from }: Shot,
  regions: readonly Region[],
  now: string,
): string {
  const glide = (side: keyof Region): string =>
    (from.moves ?? []).reduce(
      (value, { at, over = MOVE_SECONDS }, index) => {
        const change =
          (regions[index + 1]?.[side] ?? 0) - (regions[index]?.[side] ?? 0);
        const progress = `clip((${now}-${at})/${over},0,1)`;
        return `${value}+${change.toFixed(4)}*pow(${progress},2)*(3-2*${progress})`;
      },
      (regions[0]?.[side] ?? 0).toFixed(4),
    );
  const left = glide("left");
  const top = glide("top");
  const right = `${left}+${glide("width")}`;
  const bottom = `${top}+${glide("height")}`;
  return `perspective=x0='${left}':y0='${top}':x1='${right}':y1='${top}':x2='${left}':y2='${bottom}':x3='${right}':y3='${bottom}':interpolation=cubic:sense=source:eval=frame`;
}

/**
 * reads what a recording holds.
 * @param picture video or audio file
 * @param sound file its sound comes from
 * @returns its length, size, frame rate, and colors
 * @throws {Error} when it cannot be read, or needs converting before it can be cut
 */
function probe(picture: string, sound: string): Probed {
  const read = (file: string): ProbeOutput =>
    JSON.parse(
      run("ffprobe", [
        ...[
          "-v",
          "error",
          "-of",
          "json",
          "-show_streams",
          "-show_format",
          file,
        ],
      ]).toString(),
    );
  const { streams, format } = read(picture);
  const video = streams.find(
    ({ codec_type: type, disposition }) =>
      type === "video" && disposition?.attached_pic !== 1,
  );
  const heard = (sound === picture ? streams : read(sound).streams).find(
    ({ codec_type: type }) => type === "audio",
  );
  const hasSound = heard !== undefined;
  const isMono = heard?.channels === 1;
  const duration = Number(format.duration);
  if (!video) return { duration, hasSound, isMono, matrix: "bt709" };
  const hold = measureLongestHold(picture);
  if (hold > LONGEST_HOLD_SECONDS)
    throw new Error(
      `${picture} holds one picture for ${hold.toFixed(2)} s, so its frame rate is uneven and cuts would miss their moment; convert it to a constant rate first`,
    );
  if (HDR_CURVES.includes(video.color_transfer ?? ""))
    throw new Error(
      `${picture} is HDR (${video.color_transfer}) and would look gray; convert it to SDR first`,
    );
  const [over = 0, under = 1] = video.avg_frame_rate.split("/").map(Number);
  const turn =
    video.side_data_list?.find(({ rotation }) => rotation !== undefined)
      ?.rotation ?? 0;
  const isOnItsSide = Math.abs(turn) % 180 === 90;
  return {
    duration,
    hasSound,
    isMono,
    size: isOnItsSide
      ? [video.height, video.width]
      : [video.width, video.height],
    fps: over / under,
    // files without a label follow the habit of their size: small ones the old matrix, HD and up the new one
    matrix: (
      video.color_space
        ? ["smpte170m", "bt470bg"].includes(video.color_space)
        : video.height < 720
    )
      ? "bt601"
      : "bt709",
  };
}

/**
 * measures the longest time a video shows one picture; the frame rates a file states do not reveal it.
 * @param file video file
 * @returns seconds between the two pictures farthest apart
 */
function measureLongestHold(file: string): number {
  const times = run("ffprobe", [
    ...["-v", "error", "-select_streams", "v:0"],
    ...["-show_entries", "packet=pts_time", "-of", "csv=p=0", file],
  ])
    .toString()
    .split("\n")
    .map(Number.parseFloat)
    .filter(Number.isFinite)
    .toSorted((a, b) => a - b);
  return times.reduce(
    (longest, time, index) =>
      Math.max(longest, time - (times[index - 1] ?? time)),
    0,
  );
}

/**
 * loads a cut list and everything it points to.
 * @param path cut list
 * @returns the project, known to be renderable
 * @throws {Error} when a time lies outside its recording, or sound without a picture is left uncovered
 */
function loadProject(path: string): Project {
  const cut = parseCut(JSON.parse(readFileSync(path, "utf8")));
  const timeline = layOut(cut);
  const locate = (file: string): string => resolve(dirname(path), file);
  const entries = Object.entries(cut.sources);
  const files = Object.fromEntries(
    entries.map(([name, { file, sound }]) => [
      name,
      { picture: locate(file), sound: locate(sound ?? file) },
    ]),
  );
  const media = Object.fromEntries(
    Object.entries(files).map(([name, { picture, sound }]) => [
      name,
      probe(picture, sound),
    ]),
  );
  const words = Object.fromEntries(
    entries.flatMap(([name, { words: file }]) =>
      file ? [[name, readWords(locate(file))]] : [],
    ),
  );
  for (const part of [...cut.clips, ...(cut.covers ?? [])]) {
    const end =
      "out" in part ? part.out : part.in + part.length * (part.speed ?? 1);
    const { duration } = media[part.source] ?? { duration: 0 };
    // a file's length is rounded, and its last picture may end a little later than its sound
    if (end > duration + 0.1)
      throw new Error(
        `${describeShot(part)} needs ${part.source} up to ${end.toFixed(2)} s, but it lasts ${duration.toFixed(2)} s`,
      );
  }
  const blind = timeline.shots.find(({ from }) => !media[from.source]?.size);
  if (blind)
    throw new Error(
      `nothing to show at ${(blind.first / timeline.fps).toFixed(2)} s: ${blind.from.source} has no picture, so cover all of it`,
    );
  return { cut, timeline, files, media, words };
}

/**
 * writes the cut as it will be heard.
 * @param project loaded project
 * @param findings what a viewer may take for a mistake
 * @returns report
 */
function writeReport(
  { cut, timeline, words }: Project,
  findings: readonly Finding[],
): string {
  const { fps, count } = timeline;
  const time = (seconds: number): string => seconds.toFixed(2).padStart(7);
  const rows = [
    ...timeline.clips.map(({ clip, first, count: pictures }) => ({
      first,
      text: `${time(first / fps)} ${time((first + pictures) / fps)}  ${clip.id}  ${clip.source} ${clip.in}-${clip.out}  ${writeHeard(clip, words[clip.source] ?? [])}`,
    })),
    ...timeline.shots
      .filter(({ from }) => "over" in from)
      .map(({ from, first, count: pictures }) => ({
        first,
        text: `${time(first / fps)} ${time((first + pictures) / fps)}    shows ${from.source} from ${from.in}${"label" in from ? `, labeled "${from.label}"` : ""}`,
      })),
  ].toSorted((a, b) => a.first - b.first);
  return [
    ...rows.map(({ text }) => text),
    `${(count / fps).toFixed(2)} s, ${cut.clips.length} clips, ${timeline.shots.length} shots`,
    ...findings.map(
      ({ check, at, message }) => `${time(at)}  ${check}: ${message}`,
    ),
    findings.length > 0
      ? `${findings.length} to look at: repair each, or note why it stays`
      : "nothing to repair found; the eye and ear still decide",
  ].join("\n");
}

/**
 * renders a project.
 * @param project loaded project
 * @param out video file to write
 * @param size delivered size, smaller for a preview
 * @param captioning captions to draw into the picture, and how many words the written ones may hold
 */
async function render(
  project: Project,
  out: string,
  size: readonly [number, number],
  { burn, most }: { readonly burn?: string; readonly most?: number },
): Promise<void> {
  const { cut, timeline, words } = project;
  const folder = mkdtempSync(join(tmpdir(), "render-cut-"));
  try {
    const base = out.slice(0, -extname(out).length);
    const sound = join(folder, "sound.f32");
    writeSound(project, sound);
    const raw = ["-f", "f32le", "-ar", `${SAMPLE_RATE}`, "-ac", `${CHANNELS}`];
    run("ffmpeg", [
      ...["-v", "error", "-y", ...raw, "-i", sound],
      ...["-c:a", "pcm_s24le", `${base}.wav`],
    ]);
    // captions given to be drawn were corrected by someone, so they are never replaced
    if (Object.keys(words).length > 0 && burn !== `${base}.srt`)
      writeFileSync(
        `${base}.srt`,
        formatSubRip(writeCaptions(timeline, words, most)),
      );
    const captions = join(folder, `captions${extname(burn ?? "")}`);
    if (burn) copyFileSync(burn, captions);
    const labels = formatLabels(timeline, cut.size);
    const labeled = join(folder, "labels.ass");
    if (labels) writeFileSync(labeled, labels);
    const drawn = [...(burn ? [captions] : []), ...(labels ? [labeled] : [])];
    const part = join(dirname(out), `.part-${basename(out)}`);
    const encoder = spawn(
      "ffmpeg",
      [
        ...["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p"],
        ...["-s", size.join("x"), "-r", `${cut.fps}`, "-i", "pipe:0"],
        ...[...raw, "-i", sound, "-map", "0:v", "-map", "1:a"],
        ...(drawn.length > 0
          ? ["-vf", drawn.map((file) => `subtitles=${file}`).join(",")]
          : []),
        // 18 is visually lossless, which a later upload or caption pass needs
        ...["-c:v", "libx264", "-preset", "medium", "-crf", "18"],
        ...["-pix_fmt", "yuv420p", "-color_range", "tv"],
        ...["-colorspace", "bt709", "-color_primaries", "bt709"],
        ...["-color_trc", "bt709", "-c:a", "aac", "-b:a", "256k"],
        ...["-movflags", "+faststart", part],
      ],
      { stdio: ["pipe", "inherit", "inherit"] },
    );
    const ended = once(encoder, "close");
    // a failed encoder closes its input; its own message and exit code tell why
    encoder.stdin.on("error", () => undefined);
    for (const shot of timeline.shots)
      await sendShot(project, shot, size, encoder.stdin);
    encoder.stdin.end();
    const [code] = (await ended) as [number | null];
    if (code !== 0) throw new Error(`ffmpeg could not write ${out}`);
    renameSync(part, out);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * writes the joined sound of all clips as raw samples.
 * @param project loaded project
 * @param path file to write
 */
function writeSound(project: Project, path: string): void {
  const { fps, clips } = project.timeline;
  const locate = (picture: number): number =>
    Math.round((picture / fps) * SAMPLE_RATE);
  const lengths = clips.map(
    ({ first, count }) => locate(first + count) - locate(first),
  );
  const file = openSync(path, "w");
  try {
    joinSound(
      lengths,
      (index) =>
        readClipSound(project, index, {
          margin: HALF_FADE_SAMPLES,
          length: lengths[index] ?? 0,
        }),
      (samples) => {
        writeSync(file, new Uint8Array(samples.buffer));
      },
    );
  } finally {
    closeSync(file);
  }
}

/**
 * reads the sound of a clip at its delivered loudness.
 * @param project loaded project
 * @param index position of the clip
 * @param span samples the clip lasts, and how many to read on each side of it
 * @returns interleaved samples, silent where the recording has none
 */
function readClipSound(
  { timeline, files, media }: Project,
  index: number,
  span: { readonly margin: number; readonly length: number },
): Float32Array {
  const wanted = span.length + 2 * span.margin;
  const samples = new Float32Array(wanted * CHANNELS);
  const clip = timeline.clips[index]?.clip;
  const recording = clip && media[clip.source];
  if (!clip || !recording?.hasSound) return samples;
  const start = Math.round(clip.in * SAMPLE_RATE) - span.margin;
  const missing = Math.max(0, -start);
  const filters = [
    `aresample=${SAMPLE_RATE}:async=1:first_pts=0`,
    // left to itself ffmpeg spreads a single channel over two at 3 dB less
    ...(recording.isMono ? ["pan=stereo|c0=c0|c1=c0"] : []),
    `volume=${clip.gain ?? 0}dB`,
    `atrim=end_sample=${wanted - missing}`,
  ];
  const heard = run("ffmpeg", [
    ...["-v", "error", "-ss", `${Math.max(0, start) / SAMPLE_RATE}`],
    ...["-i", files[clip.source]?.sound ?? "", "-map", "0:a:0"],
    ...[
      "-af",
      filters.join(","),
      "-ac",
      `${CHANNELS}`,
      "-f",
      "f32le",
      "pipe:1",
    ],
  ]);
  samples.set(
    new Float32Array(new Uint8Array(heard).buffer).subarray(
      0,
      (wanted - missing) * CHANNELS,
    ),
    missing * CHANNELS,
  );
  return samples;
}

/**
 * reads a clip with what surrounds it, to judge where it was cut.
 * @param project loaded project
 * @param index position of the clip
 * @returns one channel of its sound without its gain, undefined when it has none
 */
function readSurroundings(
  project: Project,
  index: number,
): Surroundings | undefined {
  const clip = project.timeline.clips[index]?.clip;
  if (!clip || !project.media[clip.source]?.hasSound) return undefined;
  const loudness = 10 ** ((clip.gain ?? 0) / 20);
  const stereo = readClipSound(project, index, {
    margin: Math.round(MARGIN_SECONDS * SAMPLE_RATE),
    length: Math.round((clip.out - clip.in) * SAMPLE_RATE),
  });
  return {
    samples: Float32Array.from(
      { length: stereo.length / CHANNELS },
      (_, frame) =>
        ((stereo[frame * CHANNELS] ?? 0) +
          (stereo[frame * CHANNELS + 1] ?? 0)) /
        CHANNELS /
        loudness,
    ),
    rate: SAMPLE_RATE,
    margin: MARGIN_SECONDS,
  };
}

/**
 * tells whether a recording looks the same at two of its seconds.
 * @param project loaded project
 * @param comparison recording, framing, and seconds to compare
 * @returns true when no point changes more than compression would change it
 */
function isStill(
  { cut, files, media }: Project,
  { source, framing, ...moments }: Comparison,
): boolean {
  const size = media[source]?.size;
  if (!size) return false;
  const filters = [
    writeCrop(locateRegion(framing, size, cut.size), size),
    `scale=${COMPARED_WIDTH}:-2:flags=area`,
    "format=gray",
  ].filter((filter) => filter !== "");
  const [before = Buffer.of(), after = Buffer.of()] = [
    moments.before,
    moments.after,
  ].map((moment) =>
    run("ffmpeg", [
      ...["-v", "error", "-ss", `${moment}`],
      ...["-i", files[source]?.picture ?? "", "-map", "0:v:0"],
      ...["-frames:v", "1", "-vf", filters.join(",")],
      ...["-f", "rawvideo", "pipe:1"],
    ]),
  );
  return (
    before.length > 0 &&
    before.length === after.length &&
    before.every(
      (point, index) => Math.abs(point - (after[index] ?? 0)) <= NOISE,
    )
  );
}

/**
 * sends the pictures of one shot to the encoder.
 * @param project loaded project
 * @param shot shot to send
 * @param size delivered size
 * @param encoder input of the encoder
 * @throws {Error} when the recording gave fewer pictures than the shot needs
 */
async function sendShot(
  { cut, files, media }: Project,
  shot: Shot,
  size: readonly [number, number],
  encoder: NodeJS.WritableStream,
): Promise<void> {
  const { from, count, elapsed } = shot;
  const {
    fps = 1,
    matrix,
    size: recorded = size,
  } = media[from.source] ?? {
    matrix: "bt709",
  };
  const speed = "speed" in from ? (from.speed ?? 1) : 1;
  const wantedAt = from.in + elapsed * speed;
  // read from half a picture early, so that the nearest picture opens the shot instead of the next one
  const start = Math.max(0, wantedAt - 0.5 / fps);
  const decoder = spawn(
    "ffmpeg",
    [
      ...["-v", "error", "-ss", `${start}`],
      ...["-i", files[from.source]?.picture ?? "", "-map", "0:v:0", "-vf"],
      writeShotFilters(
        shot,
        { matrix, size: recorded, lead: wantedAt - start },
        { size, fps: cut.fps },
      ),
      ...["-frames:v", `${count}`, "-f", "rawvideo", "pipe:1"],
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const wanted = (count * size[0] * size[1] * 3) / 2;
  let sent = 0;
  for await (const chunk of decoder.stdout as AsyncIterable<Buffer>) {
    sent += chunk.length;
    // waits until the encoder took the pictures, or they would pile up in memory
    await new Promise<void>((done) => encoder.write(chunk, () => done()));
  }
  if (sent !== wanted)
    throw new Error(
      `${describeShot(from)} gave ${sent} of ${wanted} bytes of picture; an ffmpeg message above may name the cause`,
    );
}

/**
 * saves the pictures around every change of picture, and the first and last ones.
 * @param out rendered video
 * @param timeline laid-out cut it was rendered from
 * @param folder folder for the strips
 */
function saveStrips(out: string, timeline: Timeline, folder: string): void {
  mkdirSync(folder, { recursive: true });
  const last = Math.max(0, timeline.count - 2 * STRIP_SIDE);
  const changes = timeline.shots
    .slice(1)
    .map(({ first }) => ({ first, from: Math.max(0, first - STRIP_SIDE) }));
  for (const { first, from } of [
    { first: 0, from: 0 },
    ...changes,
    { first: timeline.count, from: last },
  ]) {
    const start = Math.max(0, from - 0.5) / timeline.fps;
    const name = (first / timeline.fps).toFixed(2).padStart(7, "0");
    run("ffmpeg", [
      ...["-v", "error", "-y", "-ss", `${start}`, "-i", out, "-vf"],
      `scale=480:-2,tile=${STRIP_SIDE}x2`,
      ...["-frames:v", "1", join(folder, `${name}.png`)],
    ]);
  }
}

/**
 * runs a program to its end.
 * @param program ffmpeg or ffprobe
 * @param args its arguments
 * @returns what it wrote
 * @throws {Error} when it is not installed or fails
 */
function run(program: string, args: readonly string[]): Buffer {
  const { error, status, stdout, stderr } = spawnSync(program, args, {
    maxBuffer: Infinity,
  });
  if (error) throw new Error(`${program} did not start: ${error.message}`);
  if (status !== 0) throw new Error(`${program}: ${stderr.toString().trim()}`);
  return stdout;
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        out: { type: "string" },
        width: { type: "string" },
        burn: { type: "string" },
        "caption-words": { type: "string" },
        strips: { type: "string" },
        help: { type: "boolean" },
      },
    });
    const [path, ...rest] = positionals;
    if (values.help) {
      console.log(HELP);
      process.exit(0);
    }
    if (!path || rest.length > 0) throw new Error("name one cut list");
    const {
      out,
      burn,
      strips,
      width: preview,
      "caption-words": limit,
    } = values;
    if (!out && (burn ?? strips ?? preview ?? limit) !== undefined)
      throw new Error("every option needs --out");
    const most = limit === undefined ? undefined : Number(limit);
    if (most !== undefined && !(Number.isInteger(most) && most > 0))
      throw new Error("--caption-words must be a whole number above 0");
    const project = loadProject(path);
    const { cut, timeline, files, media, words } = project;
    const findings = [
      ...findFaults(cut, timeline, media, words, (comparison) =>
        isStill(project, comparison),
      ),
      ...findSoundFaults(timeline.clips, timeline.fps, (index) =>
        readSurroundings(project, index),
      ),
    ].toSorted((a, b) => a.at - b.at);
    console.log(writeReport(project, findings));
    if (out) {
      const target = resolve(out);
      if (extname(target) !== ".mp4") throw new Error("--out must end in .mp4");
      const recorded = Object.values(files).flatMap(({ picture, sound }) => [
        picture,
        sound,
      ]);
      const written = [target, `${target.slice(0, -4)}.wav`];
      if (written.some((file) => recorded.includes(file)))
        throw new Error("--out would overwrite a recording");
      const width = Number(preview ?? cut.size[0]);
      if (!Number.isInteger(width) || width < 2 || width % 2 !== 0)
        throw new Error("--width must be an even whole number");
      const height = 2 * Math.round((width * cut.size[1]) / cut.size[0] / 2);
      mkdirSync(dirname(target), { recursive: true });
      await render(project, target, [width, height], {
        burn: burn && resolve(burn),
        most,
      });
      if (strips) saveStrips(target, timeline, resolve(strips));
      console.log(`wrote ${out}`);
    }
    process.exit(!out && findings.length > 0 ? 1 : 0);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
}
