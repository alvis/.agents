#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

/** one row of the script */
export interface Line {
  /** unique number the presenter says before each take */
  readonly id: string;
  /** job the line does in the demo */
  readonly part: Part;
  /** words to speak with cues in square brackets, empty when silent */
  readonly say: string;
  /** what happens on the product, empty when it is not shown */
  readonly screen: string;
  /** what the viewer may not miss, empty when nothing is shown */
  readonly mustSee: string;
  /** what fills the picture */
  readonly camera: Camera;
  /** planned length */
  readonly seconds: number;
}

/** another way to say a line */
export interface Wording {
  /** id of the line it could replace */
  readonly line: string;
  /** words to speak */
  readonly say: string;
}

/** script of a recorded demo */
export interface TakeSheet {
  /** lines in the order the viewer hears them */
  readonly lines: readonly Line[];
  /** alternatives offered to the presenter */
  readonly wordings: readonly Wording[];
}

/** what the script is held to */
export interface Target {
  /** length the whole demo may take, in seconds */
  readonly length: number;
  /** speaking pace in words a minute */
  readonly pace: number;
}

/** one thing to change before anyone records */
export interface Finding {
  /** where it is: a line id, or `all` for the whole script */
  readonly line: string;
  /** what is wrong and what to do about it */
  readonly message: string;
}

/** job a line does in the demo */
type Part = (typeof PARTS)[number];

/** what fills the picture while a line runs */
type Camera = (typeof CAMERAS)[number];

/** one Markdown table as column names and rows keyed by them */
interface Table {
  /** column names in order */
  readonly columns: readonly string[];
  /** cells by column name */
  readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
}

const HELP = `usage: bun run take-sheet.ts check <take-sheet.md> --length <seconds> [--pace <words a minute>]
       bun run take-sheet.ts prompter <take-sheet.md>

check     lists when each line starts and how long its words take, then what to fix before recording.
          Exits 1 when something needs fixing and 2 when the sheet cannot be read.
prompter  prints the words to read: lines spoken on camera first, then the voice-only lines.

The sheet is Markdown with a table holding the columns Line, Part, Say, Screen, Must see, Camera, and Seconds,
and optionally a second table holding only Line and Say with other wordings.`;

const PARTS = ["open", "result", "path", "proof", "ask"] as const;

const CAMERAS = ["face", "inset", "screen", "card"] as const;

/** pictures that show the product */
const PRODUCT_CAMERAS: readonly Camera[] = ["inset", "screen"];

/** pictures the presenter is filmed for */
const FILMED_CAMERAS: readonly Camera[] = ["face", "inset"];

const COLUMNS = [
  "Line",
  "Part",
  "Say",
  "Screen",
  "Must see",
  "Camera",
  "Seconds",
];

/** middle of ordinary speech, which runs from about 130 to 170 words a minute */
const DEFAULT_PACE = 150;

/** a `[beat]` cue is a pause of about a second */
const BEAT = 1;

/** a line is repeated whole after a stumble and holds one picture, and past this it does neither well */
const LONGEST_LINE = 10;

/** the average viewer of a short product video leaves about halfway through */
const LATEST_RESULT = 0.5;

/** the product is what the viewer came to see, so it takes more time than anything else together */
const LEAST_PRODUCT = 0.5;

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/**
 * reads the script and the other wordings out of a Markdown take sheet.
 * @param text Markdown of the sheet
 * @returns the lines and wordings it holds
 * @throws {Error} when there is no script or a wording names a line that is not in it
 */
export function parseTakeSheet(text: string): TakeSheet {
  const tables = readTables(text);
  const script = tables.find(({ columns }) => columns.includes("Seconds"));
  if (!script?.rows.length) {
    throw new Error(
      "no script table with a Seconds column and at least one line",
    );
  }
  const missing = COLUMNS.filter((name) => !script.columns.includes(name));
  if (missing.length) {
    throw new Error(`the script table has no column ${missing.join(", ")}`);
  }

  const lines = script.rows.map(readLine);
  const ids = new Set<string>();
  for (const { id } of lines) {
    if (ids.has(id)) throw new Error(`line ${id} appears twice`);
    ids.add(id);
  }

  const wordings = tables
    .filter(({ columns }) => columns.join() === "Line,Say")
    .flatMap(({ rows }) => rows)
    .map((row) => ({ line: row["Line"] ?? "", say: readText(row["Say"]) }));
  const stray = wordings.find(({ line }) => !ids.has(line));
  if (stray) {
    throw new Error(
      `other wording for line ${stray.line}, which is not in the script`,
    );
  }

  return { lines, wordings };
}

/**
 * finds what would go wrong if the script were recorded as it stands.
 * @param sheet script to check
 * @param target length and pace it is held to
 * @returns findings in script order, those about the whole script last
 */
export function checkTakeSheet(sheet: TakeSheet, target: Target): Finding[] {
  const { lines, wordings } = sheet;
  const total = sumSeconds(lines);
  const resultAt = findResult(lines);
  const product = measureProduct(lines);

  const byLine = lines.flatMap((line) => [
    ...checkWords(line.id, line.say, line.seconds, target.pace),
    ...wordings
      .filter((wording) => wording.line === line.id)
      .flatMap(({ say }) =>
        checkWords(line.id, say, line.seconds, target.pace).map((finding) => ({
          ...finding,
          message: `other wording: ${finding.message}`,
        })),
      ),
    ...checkPicture(line),
  ]);

  const overall = [
    total > target.length &&
      `runs ${formatSeconds(total)} s, over the ${formatSeconds(target.length)} s allowed; cut a line`,
    resultAt === undefined &&
      "no result line; show the finished result before how it is reached",
    resultAt !== undefined &&
      resultAt >= total * LATEST_RESULT &&
      `the result first shows at ${formatClock(resultAt)}, in the second half; move it forward`,
    product <= LEAST_PRODUCT &&
      `the product is on screen for ${formatShare(product)} of the time; show it for more than half`,
  ].filter((message) => typeof message === "string");

  return [...byLine, ...overall.map((message) => ({ line: "all", message }))];
}

/**
 * lays out when each line starts and how long its words take.
 * @param sheet script to lay out
 * @param target length and pace it is held to
 * @returns one text row per line and a summary
 */
export function formatTimeline(sheet: TakeSheet, target: Target): string {
  const { lines } = sheet;
  const resultAt = findResult(lines);
  const rows = lines.map((line, index) =>
    [
      formatClock(sumSeconds(lines.slice(0, index))),
      line.id.padStart(4),
      line.part.padEnd(6),
      line.camera.padEnd(6),
      `${formatSeconds(measureSpeech(line.say, target.pace))} s of speech in ${formatSeconds(line.seconds)} s`,
    ].join("  "),
  );
  const summary = [
    `total ${formatClock(sumSeconds(lines))} of ${formatClock(target.length)}`,
    `result from ${resultAt === undefined ? "nowhere" : formatClock(resultAt)}`,
    `product on screen ${formatShare(measureProduct(lines))}`,
  ].join(" · ");

  return [...rows, summary].join("\n");
}

/**
 * writes the words for a teleprompter, grouped by recording set-up.
 * @param sheet script to read from
 * @returns numbered text without anything the presenter should not say, other than numbers and cues
 */
export function formatPrompter(sheet: TakeSheet): string {
  const isSpoken = ({ say }: Line): boolean => say !== "";
  const isFilmed = ({ camera }: Line): boolean =>
    FILMED_CAMERAS.includes(camera);
  const groups = [
    {
      title: "ON CAMERA",
      lines: sheet.lines.filter((line) => isFilmed(line) && isSpoken(line)),
    },
    {
      title: "VOICE ONLY",
      lines: sheet.lines.filter((line) => !isFilmed(line) && isSpoken(line)),
    },
  ];

  return groups
    .filter(({ lines }) => lines.length > 0)
    .flatMap(({ title, lines }) => [
      `=== ${title} ===`,
      ...lines.flatMap(({ id, say }) => [
        `[${id}]\n${say}`,
        ...sheet.wordings
          .filter(({ line }) => line === id)
          .map((wording) => `[${id}, another wording]\n${wording.say}`),
      ]),
    ])
    .join("\n\n");
}

/**
 * reads every Markdown table in a text.
 * @param text Markdown to read
 * @returns the tables in order
 * @throws {Error} when a row has another number of cells than its header
 */
function readTables(text: string): Table[] {
  const blocks: string[][] = [[]];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith("|")) blocks.at(-1)?.push(line.trim());
    else if (blocks.at(-1)?.length) blocks.push([]);
  }

  return blocks
    .filter(({ length }) => length > 0)
    .map(([header = "", , ...body]) => {
      const columns = splitRow(header);
      const rows = body.map((row) => {
        const cells = splitRow(row);
        if (cells.length !== columns.length) {
          throw new Error(
            `row "${row.slice(0, 40)}" has ${cells.length} cells instead of ${columns.length}; write | inside a cell as \\|`,
          );
        }

        return Object.fromEntries(
          columns.map((name, index) => [name, cells[index] ?? ""]),
        );
      });

      return { columns, rows };
    });
}

/**
 * splits a table row at its unescaped bars.
 * @param row trimmed row that starts with a bar
 * @returns trimmed cells with escaped bars restored
 */
function splitRow(row: string): string[] {
  return row
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));
}

/**
 * turns one table row into a line of the script.
 * @param row cells by column name
 * @returns the line
 * @throws {Error} when a cell holds a value the script cannot use
 */
function readLine(row: Readonly<Record<string, string>>): Line {
  const id = row["Line"] ?? "";
  if (!id) throw new Error("a line has no number");
  const part = PARTS.find((name) => name === row["Part"]);
  if (!part) {
    throw new Error(
      `line ${id}: Part is "${row["Part"]}", not one of ${PARTS.join(", ")}`,
    );
  }
  const camera = CAMERAS.find((name) => name === row["Camera"]);
  if (!camera) {
    throw new Error(
      `line ${id}: Camera is "${row["Camera"]}", not one of ${CAMERAS.join(", ")}`,
    );
  }
  const seconds = Number(row["Seconds"] || Number.NaN);
  if (!(seconds > 0 && Number.isFinite(seconds))) {
    throw new Error(`line ${id}: Seconds is "${row["Seconds"]}", not a length`);
  }

  return {
    id,
    part,
    say: readText(row["Say"]),
    screen: readText(row["Screen"]),
    mustSee: readText(row["Must see"]),
    camera,
    seconds,
  };
}

/**
 * reads a cell in which a dash means nothing.
 * @param cell cell text
 * @returns the text, empty for a dash
 */
function readText(cell = ""): string {
  return /^[—–-]*$/.test(cell) ? "" : cell;
}

/**
 * checks that words fit their time and can be read without stalling.
 * @param line id of the line they belong to
 * @param say words with their cues
 * @param seconds planned length
 * @param pace words a minute
 * @returns findings about the words
 */
function checkWords(
  line: string,
  say: string,
  seconds: number,
  pace: number,
): Finding[] {
  const speech = measureSpeech(say, pace);

  return [
    speech > seconds &&
      `${formatSeconds(speech)} s of speech in ${formatSeconds(seconds)} s; cut words`,
    speech > LONGEST_LINE &&
      `${formatSeconds(speech)} s of speech in one line; split it at the thought`,
    /[\d$£€¥%&@#+=/]/.test(removeCues(say)) &&
      "holds a digit or symbol; write it the way it is said",
  ]
    .filter((message) => typeof message === "string")
    .map((message) => ({ line, message }));
}

/**
 * checks that the picture of a line shows what the line needs.
 * @param line line to check
 * @returns findings about the picture
 */
function checkPicture({ id, screen, mustSee, camera }: Line): Finding[] {
  if (camera === "face") {
    return screen || mustSee
      ? [
          {
            line: id,
            message:
              "shows only the face, which hides the screen; use inset or screen, or split it",
          },
        ]
      : [];
  }

  return mustSee
    ? []
    : [
        {
          line: id,
          message: `shows the ${camera} without saying what must be seen`,
        },
      ];
}

/**
 * measures how long words and the pauses between them take.
 * @param say words with their cues
 * @param pace words a minute
 * @returns seconds
 */
function measureSpeech(say: string, pace: number): number {
  const words = [...wordSegmenter.segment(removeCues(say))].filter(
    ({ isWordLike }) => isWordLike,
  );

  const beats = say.match(/\[beat\]/g)?.length ?? 0;

  return (words.length / pace) * 60 + beats * BEAT;
}

/**
 * removes what the presenter reads but does not say.
 * @param say words with their cues
 * @returns spoken words alone
 */
function removeCues(say: string): string {
  return say.replace(/\[[^\]]*\]/g, " ");
}

/**
 * adds up planned lengths.
 * @param lines lines to add
 * @returns seconds
 */
function sumSeconds(lines: readonly Line[]): number {
  return lines.reduce((total, { seconds }) => total + seconds, 0);
}

/**
 * finds when the viewer first sees the result.
 * @param lines whole script
 * @returns seconds from the start, or undefined when no line shows it
 */
function findResult(lines: readonly Line[]): number | undefined {
  const index = lines.findIndex(({ part }) => part === "result");

  return index < 0 ? undefined : sumSeconds(lines.slice(0, index));
}

/**
 * measures how much of the time shows the product.
 * @param lines whole script
 * @returns share from 0 to 1
 */
function measureProduct(lines: readonly Line[]): number {
  return (
    sumSeconds(lines.filter(({ camera }) => PRODUCT_CAMERAS.includes(camera))) /
    sumSeconds(lines)
  );
}

/**
 * writes a length without needless decimals.
 * @param seconds length
 * @returns seconds with at most one decimal
 */
function formatSeconds(seconds: number): string {
  return String(Math.round(seconds * 10) / 10);
}

/**
 * writes a moment as a player shows it.
 * @param seconds moment
 * @returns minutes and seconds
 */
function formatClock(seconds: number): string {
  const whole = Math.round(seconds);

  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * writes a share as a percentage.
 * @param share from 0 to 1
 * @returns whole percent
 */
function formatShare(share: number): string {
  return `${Math.round(share * 100)} %`;
}

/**
 * reads a positive number from an option.
 * @param name option name
 * @param value text given
 * @returns the number
 * @throws {Error} when it is not a positive number
 */
function readPositive(name: string, value: string | undefined): number {
  const number = Number(value || Number.NaN);
  if (!(number > 0 && Number.isFinite(number))) {
    throw new Error(`--${name} needs a positive number`);
  }

  return number;
}

/**
 * runs the command line.
 * @param args arguments after the script name
 * @returns text to print and the exit code
 */
function run(args: readonly string[]): { output: string; code: number } {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      length: { type: "string" },
      pace: { type: "string", default: String(DEFAULT_PACE) },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { output: HELP, code: 0 };
  const [action, path, ...rest] = positionals;
  if (!path || rest.length || (action !== "check" && action !== "prompter")) {
    return { output: HELP, code: 2 };
  }
  const readSheet = (): TakeSheet => parseTakeSheet(readFileSync(path, "utf8"));
  if (action === "prompter") {
    return { output: formatPrompter(readSheet()), code: 0 };
  }

  const target = {
    length: readPositive("length", values.length),
    pace: readPositive("pace", values.pace),
  };
  const sheet = readSheet();
  const findings = checkTakeSheet(sheet, target);

  return {
    output: [
      formatTimeline(sheet, target),
      "",
      ...findings.map(({ line, message }) =>
        line === "all" ? message : `line ${line}: ${message}`,
      ),
      findings.length ? `${findings.length} to fix` : "ready to read aloud",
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
    console.error(`cannot read the take sheet: ${(error as Error).message}`);
    process.exitCode = 2;
  }
}
