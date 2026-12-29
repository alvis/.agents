#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";

/** one row of the shot table */
export interface Shot {
  /** name every folder, note, and cut uses for the shot */
  readonly id: string;
  /** first frame it shows, counted from 0 over the whole film */
  readonly start: number;
  /** last frame it shows */
  readonly end: number;
  /** the one skill that makes it, empty when nobody does yet */
  readonly maker: string;
  /** finished clip, relative to the plan, empty when there is none */
  readonly file: string;
  /** how far it is */
  readonly status: ShotStatus;
  /** who watched the finished clip, empty when nobody did */
  readonly checker: string;
}

/** one row of the cut table */
export interface Cut {
  /** shot before the cut */
  readonly from: string;
  /** shot after the cut */
  readonly to: string;
  /** what comparing the two frames showed */
  readonly result: CutResult;
  /** picture of the frames compared, relative to the plan, empty when there is none */
  readonly evidence: string;
}

/** plan of a film made in shots */
export interface Production {
  /** pictures a second, the same for every shot */
  readonly fps: number;
  /** picture width in pixels */
  readonly width: number;
  /** picture height in pixels */
  readonly height: number;
  /** pictures in the whole film */
  readonly frames: number;
  /** finished film, relative to the plan, empty until it is named */
  readonly film: string;
  /** shots in the order they play */
  readonly shots: readonly Shot[];
  /** cuts between neighbouring shots */
  readonly cuts: readonly Cut[];
}

/** what a video file really holds */
export interface Clip {
  /** pictures it shows, which can be fewer than it stores */
  readonly frames: number;
  /** pictures a second */
  readonly fps: number;
  /** picture width in pixels, as a player shows it */
  readonly width: number;
  /** picture height in pixels, as a player shows it */
  readonly height: number;
}

/** one thing to fix */
export interface Finding {
  /** the shot, the cut, or `film` */
  readonly where: string;
  /** what is wrong */
  readonly message: string;
}

/** how a production is checked */
export interface CheckOptions {
  /** measures a file named in the plan, or returns nothing when it holds no picture */
  readonly probe: (path: string) => Clip | undefined;
  /** when a file named in the plan last changed, or nothing when it does not exist */
  readonly modifiedAt: (path: string) => number | undefined;
  /** whether the film must be ready to hand over */
  readonly isFinal: boolean;
}

/** how far a shot is */
type ShotStatus = (typeof SHOT_STATUSES)[number];

/** what comparing a cut showed */
type CutResult = (typeof CUT_RESULTS)[number];

/** cells of one table row by column name */
type Row = Readonly<Record<string, string>>;

/** one Markdown table */
interface Table {
  /** column names in order */
  readonly columns: readonly string[];
  /** rows in order */
  readonly rows: readonly Row[];
}

const HELP = `usage: bun run check-production.ts <production.md> [--final]

Checks that the shots cover the film without a gap or an overlap, and that every finished shot is a file of the
right length, rate, and size. A cut that passed must name a picture made after both of its shots. With --final, also
checks that every shot is accepted, every cut passed, and the finished film is as long as the plan. It does not read
the final checks. Paths in the plan are relative to it. Needs ffprobe once a shot is finished.

Exits 1 when something needs fixing and 2 when the check cannot run.`;

const SHOT_STATUSES = ["planned", "making", "unchecked", "accepted"] as const;

const CUT_RESULTS = ["unchecked", "pass", "fail"] as const;

/** statuses that promise a file */
const FINISHED: readonly ShotStatus[] = ["unchecked", "accepted"];

const SHOT_COLUMNS = [
  "Shot",
  "Frames",
  "Made by",
  "File",
  "Status",
  "Checked by",
];

const CUT_COLUMNS = ["From", "To", "Result", "Frames compared"];

/** half the distance between 23.976 and 24, the closest two rates in use */
const RATE_TOLERANCE = 0.012;

/**
 * reads the plan of a film out of its Markdown page
 * @param text Markdown of the plan
 * @returns the film settings, shots, and cuts it holds
 * @throws {Error} when a setting is unusable, a table is missing, or two shots share a name
 */
export function parseProduction(text: string): Production {
  const settings = readSettings(text);
  const fps = readRate(settings["fps"]);
  if (!(fps > 0)) throw new Error("fps in the front matter is not a rate");
  const size = /^(\d+)x(\d+)$/.exec(settings["size"] ?? "");
  if (!size) {
    throw new Error("size in the front matter is not a size like 1920x1080");
  }
  const seconds = Number.parseFloat(settings["duration"] ?? "");
  if (!(seconds > 0)) {
    throw new Error("duration in the front matter is not a length in seconds");
  }

  const tables = readTables(text);
  const shots = readRows(tables, "Shot", SHOT_COLUMNS).map(readShot);
  if (!shots.length) throw new Error("no shot table with at least one shot");
  const repeated = shots.find(
    ({ id }, index) => shots.findIndex((shot) => shot.id === id) < index,
  );
  if (repeated) throw new Error(`shot ${repeated.id} appears twice`);

  return {
    fps,
    width: Number(size[1]),
    height: Number(size[2]),
    frames: Math.round(seconds * fps),
    film: readText(settings["film"]),
    shots,
    cuts: readRows(tables, "From", CUT_COLUMNS).map(readCut),
  };
}

/**
 * finds what keeps a film from being what its plan says
 * @param production plan to check
 * @param options how to measure files and how strict to be
 * @returns findings by shot, then by cut, then about the film
 */
export function checkProduction(
  production: Production,
  options: CheckOptions,
): Finding[] {
  const { shots } = production;
  const reports = [
    ...shots.map((shot, index) => ({
      where: shot.id,
      messages: [
        ...checkRange(shot, shots[index - 1]),
        ...checkOwnership(shot, shots.slice(0, index)),
        ...checkShotFile(shot, production, options),
      ],
    })),
    ...checkCuts(production, options),
    { where: "film", messages: checkFilm(production, options) },
  ];

  return reports.flatMap(({ where, messages }) =>
    messages.map((message) => ({ where, message })),
  );
}

/**
 * lays out when each shot plays and how far the film is
 * @param production plan to lay out
 * @returns one text row per shot and a summary
 */
export function formatShots(production: Production): string {
  const { fps, shots, cuts } = production;
  const rows = shots.map(({ id, start, end, maker, status, checker }) =>
    [
      id.padEnd(4),
      `${(start / fps).toFixed(2)} s`.padStart(7),
      `${((end - start + 1) / fps).toFixed(2)} s`,
      status.padEnd(9),
      checker ? `${maker}, checked by ${checker}` : maker,
    ].join("  "),
  );
  const accepted = shots.filter(({ status }) => status === "accepted");
  const passed = cuts.filter(({ result }) => result === "pass");

  return [
    ...rows,
    `${accepted.length} of ${shots.length} shots accepted · ${passed.length} of ${shots.length - 1} cuts passed`,
  ].join("\n");
}

/**
 * checks that a shot starts where the one before it ends
 * @param shot shot to check
 * @param previous shot before it, if any
 * @returns messages about its frames
 */
function checkRange(shot: Shot, previous?: Shot): string[] {
  const next = previous ? previous.end + 1 : 0;

  return [
    shot.end < shot.start && "ends before it starts",
    shot.start > next &&
      `${formatFrames(next, shot.start - 1)} ${shot.start - next > 1 ? "belong" : "belongs"} to no shot`,
    shot.start < next &&
      `${formatFrames(shot.start, next - 1)} ${next - shot.start > 1 ? "are" : "is"} already in the shot before`,
  ].filter((message) => typeof message === "string");
}

/**
 * checks that one maker owns the shot and its file
 * @param shot shot to check
 * @param earlier shots before it
 * @returns messages about who makes what
 */
function checkOwnership(shot: Shot, earlier: readonly Shot[]): string[] {
  const twin = shot.file
    ? earlier.find(({ file }) => normalize(file) === normalize(shot.file))
    : undefined;

  return [
    !shot.maker && "has no maker",
    twin && `${shot.file} is also the file of ${twin.id}`,
    shot.status === "accepted" &&
      !shot.checker &&
      "is accepted without saying who watched it",
  ].filter((message) => typeof message === "string");
}

/**
 * checks that a finished shot is the clip the plan promises
 * @param shot shot to check
 * @param production plan it belongs to
 * @param options how to measure files and how strict to be
 * @returns messages about its state and file
 */
function checkShotFile(
  shot: Shot,
  production: Production,
  options: CheckOptions,
): string[] {
  const { status, file, start, end } = shot;
  const progress =
    options.isFinal && status !== "accepted"
      ? [`is ${status}, not accepted`]
      : [];
  if (!FINISHED.includes(status)) return progress;
  if (!file) return [...progress, `is ${status} without a file`];

  return [
    ...progress,
    ...checkClip(file, end - start + 1, production, options),
  ];
}

/**
 * checks the cut table against the order of the shots
 * @param production plan to check
 * @param options how to look at files and how strict to be
 * @returns messages by cut
 */
function checkCuts(
  production: Production,
  options: CheckOptions,
): Array<{ where: string; messages: string[] }> {
  const { shots, cuts } = production;
  const joins = shots
    .slice(1)
    .map(({ id }, index) => `${shots[index]?.id} to ${id}`);
  const recorded = cuts.map((cut) => {
    const where = `${cut.from} to ${cut.to}`;

    return {
      where,
      messages: [
        !joins.includes(where) && "are not neighbours in the shot table",
        ...(cut.result === "pass" ? checkEvidence(cut, shots, options) : []),
        options.isFinal &&
          cut.result !== "pass" &&
          `is ${cut.result}, not pass`,
      ].filter((message) => typeof message === "string"),
    };
  });
  const missing = options.isFinal
    ? joins.filter((join) => !recorded.some(({ where }) => where === join))
    : [];

  return [
    ...recorded,
    ...missing.map((where) => ({ where, messages: ["was never compared"] })),
  ];
}

/**
 * checks that the picture of a passed cut shows its shots as they are now
 * @param cut cut that passed
 * @param shots every shot of the plan
 * @param options how to look at files
 * @returns messages about the picture
 */
function checkEvidence(
  cut: Cut,
  shots: readonly Shot[],
  options: CheckOptions,
): string[] {
  const { from, to, evidence } = cut;
  if (!evidence) return ["passed without naming the frames compared"];
  const compared = options.modifiedAt(evidence);
  if (compared === undefined) return [`${evidence} does not exist`];

  return shots
    .filter(({ id, file }) => file && (id === from || id === to))
    .filter(({ file }) => (options.modifiedAt(file) ?? 0) > compared)
    .map(({ file }) => `${evidence} is older than ${file}`);
}

/**
 * checks the length of the film, and the finished file once it is due
 * @param production plan to check
 * @param options how to measure files and how strict to be
 * @returns messages about the whole film
 */
function checkFilm(production: Production, options: CheckOptions): string[] {
  const { film, frames, shots } = production;
  const end = shots.at(-1)?.end;
  const length =
    end === frames - 1
      ? []
      : [`the last shot ends at frame ${end}, not ${frames - 1}`];
  if (!options.isFinal) return length;
  if (!film) return [...length, "the plan names no finished film"];

  return [...length, ...checkClip(film, frames, production, options)];
}

/**
 * measures one file against what the plan promises
 * @param file path named in the plan
 * @param frames pictures it must hold
 * @param production plan it belongs to
 * @param options how to measure files
 * @returns messages about the file
 */
function checkClip(
  file: string,
  frames: number,
  production: Production,
  options: CheckOptions,
): string[] {
  const { fps, width, height } = production;
  const clip = options.probe(file);
  if (!clip) return [`${file} is missing or holds no picture`];

  return [
    clip.frames !== frames &&
      `${file} has ${clip.frames} frames, not ${frames}`,
    Math.abs(clip.fps - fps) > RATE_TOLERANCE &&
      `${file} runs at ${formatRate(clip.fps)} fps, not ${formatRate(fps)}`,
    (clip.width !== width || clip.height !== height) &&
      `${file} is ${clip.width}x${clip.height}, not ${width}x${height}`,
  ].filter((message) => typeof message === "string");
}

/**
 * reads the settings between the lines that fence the front matter
 * @param text Markdown to read
 * @returns values by name without their comments
 */
function readSettings(text: string): Row {
  const [, block = ""] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text) ?? [];
  const settings = [...block.matchAll(/^(\w+):[ \t]*(.*)$/gm)];

  return Object.fromEntries(
    settings.map(([, name = "", value = ""]) => [
      name,
      value.replace(/(?:^|\s)#.*$/, "").trim(),
    ]),
  );
}

/**
 * reads every Markdown table in a text
 * @param text Markdown to read
 * @returns the tables in order
 */
function readTables(text: string): Table[] {
  const blocks = text.match(/^[ \t]*\|.*(?:\r?\n[ \t]*\|.*)*/gm) ?? [];

  return blocks.map((block) => {
    const [columns = [], , ...body] = block.split(/\r?\n/).map(splitRow);

    return { columns, rows: body.map((cells) => nameCells(cells, columns)) };
  });
}

/**
 * gives each cell of a row the name of its column
 * @param cells cells of the row
 * @param columns column names in order
 * @returns the row
 * @throws {Error} when the row has another number of cells than there are columns
 */
function nameCells(cells: readonly string[], columns: readonly string[]): Row {
  if (cells.length !== columns.length) {
    throw new Error(
      `the row of "${cells[0]}" has ${cells.length} cells instead of ${columns.length}; write | inside a cell as \\|`,
    );
  }

  return Object.fromEntries(cells.map((cell, index) => [columns[index], cell]));
}

/**
 * splits a table row at its unescaped bars
 * @param row row that starts with a bar
 * @returns trimmed cells with escaped bars restored
 */
function splitRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));
}

/**
 * picks the rows of the table that starts with a column
 * @param tables every table of the plan
 * @param first name of its first column
 * @param needed columns it must have
 * @returns its rows, none when there is no such table
 * @throws {Error} when the table lacks a column
 */
function readRows(
  tables: readonly Table[],
  first: string,
  needed: readonly string[],
): readonly Row[] {
  const table = tables.find(({ columns }) => columns[0] === first);
  if (!table) return [];
  const missing = needed.filter((name) => !table.columns.includes(name));
  if (missing.length) {
    throw new Error(`the ${first} table has no column ${missing.join(", ")}`);
  }

  return table.rows;
}

/**
 * turns one table row into a shot
 * @param row cells by column name
 * @returns the shot
 * @throws {Error} when its name, frames, or status cannot be used
 */
function readShot(row: Row): Shot {
  const id = readText(row["Shot"]);
  if (!id) throw new Error("a shot has no name");
  const range = /^(\d+)\s*[–-]\s*(\d+)$/.exec(row["Frames"] ?? "");
  if (!range) {
    throw new Error(
      `shot ${id}: Frames is "${row["Frames"]}", not a range like 0–95`,
    );
  }

  return {
    id,
    start: Number(range[1]),
    end: Number(range[2]),
    maker: readText(row["Made by"]),
    file: readText(row["File"]),
    status: readChoice(`shot ${id}: Status`, row["Status"], SHOT_STATUSES),
    checker: readText(row["Checked by"]),
  };
}

/**
 * turns one table row into a cut
 * @param row cells by column name
 * @returns the cut
 */
function readCut(row: Row): Cut {
  const from = readText(row["From"]);
  const to = readText(row["To"]);

  return {
    from,
    to,
    result: readChoice(
      `cut ${from} to ${to}: Result`,
      row["Result"],
      CUT_RESULTS,
    ),
    evidence: readText(row["Frames compared"]),
  };
}

/**
 * reads a cell that must hold one of a few words
 * @param label what the cell is, for the message
 * @param cell cell text
 * @param choices words it may hold
 * @returns the word
 * @throws {Error} when it holds anything else
 */
function readChoice<Choice extends string>(
  label: string,
  cell: string | undefined,
  choices: readonly Choice[],
): Choice {
  const choice = choices.find((name) => name === cell);
  if (!choice) {
    throw new Error(`${label} is "${cell}", not one of ${choices.join(", ")}`);
  }

  return choice;
}

/**
 * reads a value in which a dash means nothing
 * @param cell cell text
 * @returns the text without code marks, empty for a dash
 */
function readText(cell = ""): string {
  return /^[—–-]*$/.test(cell) ? "" : cell.replace(/^`(.*)`$/, "$1");
}

/**
 * reads a frame rate written as a number or a fraction
 * @param rate text such as `24` or `24000/1001`
 * @returns pictures a second, or not a number
 */
function readRate(rate = ""): number {
  const [pictures, seconds = "1"] = rate.split("/");

  return Number(pictures || Number.NaN) / Number(seconds);
}

/**
 * names one frame or a run of them
 * @param first first frame
 * @param last last frame
 * @returns words for the message
 */
function formatFrames(first: number, last: number): string {
  return first === last ? `frame ${first}` : `frames ${first} to ${last}`;
}

/**
 * writes a frame rate without needless decimals
 * @param fps pictures a second
 * @returns at most three decimals, which tells 23.976 from 24
 */
function formatRate(fps: number): string {
  return String(Math.round(fps * 1000) / 1000);
}

/**
 * measures a video file with ffprobe, decoding it, because a clip cut without re-encoding stores frames it never shows
 * @param path file to measure
 * @returns what it holds, or nothing when it is missing or has no picture
 * @throws {Error} when ffprobe cannot be started
 */
function probeClip(path: string): Clip | undefined {
  if (!existsSync(path)) return undefined;
  const { error, status, stdout } = spawnSync(
    "ffprobe",
    [
      ..."-v error -count_frames -select_streams v:0 -of json".split(" "),
      "-show_entries",
      "stream=nb_read_frames,avg_frame_rate,width,height:stream_side_data=rotation",
      path,
    ],
    { encoding: "utf8" },
  );
  if (error) throw new Error(`ffprobe did not start: ${error.message}`);
  if (status !== 0) return undefined;
  const { streams } = JSON.parse(stdout) as {
    streams: ReadonlyArray<{
      nb_read_frames: string;
      avg_frame_rate: string;
      width: number;
      height: number;
      side_data_list?: ReadonlyArray<{ rotation?: number }>;
    }>;
  };
  const [stream] = streams;
  if (!stream) return undefined;
  const { width, height, side_data_list: sideData = [] } = stream;
  const isSideways = sideData.some(({ rotation = 0 }) => rotation % 180 !== 0);

  return {
    frames: Number(stream.nb_read_frames),
    fps: readRate(stream.avg_frame_rate),
    width: isSideways ? height : width,
    height: isSideways ? width : height,
  };
}

/**
 * runs the command line
 * @param args arguments after the script name
 * @returns text to print and the exit code
 */
function run(args: readonly string[]): { output: string; code: number } {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { final: { type: "boolean" }, help: { type: "boolean" } },
  });
  if (values.help) return { output: HELP, code: 0 };
  const [path, ...rest] = positionals;
  if (!path || rest.length) return { output: HELP, code: 2 };

  const isFinal = values.final ?? false;
  const production = parseProduction(readFileSync(path, "utf8"));
  const locate = (file: string): string => resolve(dirname(path), file);
  const findings = checkProduction(production, {
    probe: (file) => probeClip(locate(file)),
    modifiedAt: (file) =>
      statSync(locate(file), { throwIfNoEntry: false })?.mtimeMs,
    isFinal,
  });
  const verdict = isFinal
    ? "shots, cuts, and film match the plan"
    : "the plan holds together";

  return {
    output: [
      formatShots(production),
      "",
      ...findings.map(({ where, message }) => `${where}: ${message}`),
      findings.length ? `${findings.length} to fix` : verdict,
    ].join("\n"),
    code: findings.length ? 1 : 0,
  };
}

if (import.meta.main) {
  try {
    const { output, code } = run(process.argv.slice(2));
    (code === 2 ? console.error : console.log)(output);
    process.exitCode = code;
  } catch (error) {
    console.error(`cannot check the plan: ${(error as Error).message}`);
    process.exitCode = 2;
  }
}
