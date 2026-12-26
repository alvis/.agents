#!/usr/bin/env bun

import { readFileSync } from "node:fs";

import { extractVisitFrames } from "./frames";
import { cutHighlights, parseClips } from "./highlights";
import { actInVisit, pickInVisit, startVisit, stopVisit } from "./recorder";
import { MAX_SEED } from "./wander";

import type { PageCommand, StartParams } from "./recorder";

/** parsed arguments of one walkthrough invocation */
export type WalkArguments =
  | ({ readonly command: "start" } & StartParams)
  | {
      readonly command: "act";
      readonly visit: string;
      readonly redact: boolean;
      readonly look: boolean;
      readonly browserCommand: PageCommand;
    }
  | { readonly command: "pick"; readonly visit: string; readonly among: number }
  | { readonly command: "stop"; readonly visit: string }
  | { readonly command: "frames"; readonly visit: string }
  | { readonly command: "highlights"; readonly clips: string; readonly out: string };

/** error carrying a process exit status out of parsing and dispatch */
export class CliExit extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.name = "CliExit";
    this.exitCode = exitCode;
  }
}

const USAGE = `usage:
  walk.ts start --visit <name> --out <dir> --url <url> [--device "<name>" | --viewport <w>x<h>] [--seed <n>] [--network slow] [--cold] [--redact] [--cdp <url>]
  walk.ts act --visit <visit-dir> [--redact] [--look] -- <agent-browser command and args...>
  walk.ts pick --visit <visit-dir> --among <n>   (prints a choice from 0 to n-1)
  walk.ts stop --visit <visit-dir>
  walk.ts frames --visit <visit-dir>
  walk.ts highlights --clips <clips.json | - for stdin> --out <file.mp4>`;
const FLAGS = new Set(["--cold", "--redact", "--look"]);

/**
 * runs one walkthrough invocation
 * @param argv arguments after the script path
 * @returns the process exit status
 */
export async function main(argv: readonly string[]): Promise<number> {
  try {
    const args = parseArguments(argv);
    if (args.command === "start") console.log(await startVisit(args));
    else if (args.command === "act") {
      const outcome = actInVisit({
        visitDir: args.visit,
        command: args.browserCommand,
        redact: args.redact,
        look: args.look,
      });
      if (!outcome.ok) {
        console.error(`walk act: ${outcome.error}`);
        return 1;
      }
      console.log(JSON.stringify(outcome.output));
    } else if (args.command === "pick")
      console.log(pickInVisit(args.visit, args.among));
    else if (args.command === "stop")
      console.log(JSON.stringify(stopVisit(args.visit)));
    else if (args.command === "frames")
      console.log(JSON.stringify(extractVisitFrames(args.visit), null, 2));
    else {
      const result = cutHighlights(
        parseClips(readFileSync(args.clips === "-" ? 0 : args.clips, "utf8")),
        args.out,
      );
      if (result.overlong)
        console.error(
          `warning: highlights run ${result.duration.toFixed(1)}s, well past the one-minute target`,
        );
      console.log(result.output);
    }

    return 0;
  } catch (exception) {
    if (exception instanceof CliExit) {
      console.error(exception.message);
      return exception.exitCode;
    }
    console.error(`walk: error: ${(exception as Error).message}`);

    return 1;
  }
}

/**
 * parses one walkthrough invocation
 * @param argv arguments after the script path
 * @returns the validated command and its options
 */
export function parseArguments(argv: readonly string[]): WalkArguments {
  const [command, ...rest] = argv;
  if (command === undefined || command === "-h" || command === "--help")
    throw new CliExit(command === undefined ? 2 : 0, USAGE);
  const separator = rest.indexOf("--");
  const options = readOptions(separator < 0 ? rest : rest.slice(0, separator));
  const required = (name: string): string => {
    const value = options.get(name);
    if (typeof value !== "string")
      throw new CliExit(2, `walk ${command}: error: ${name} is required\n${USAGE}`);
    return value;
  };
  const optional = (name: string): string | null => {
    const value = options.get(name);
    return typeof value === "string" ? value : null;
  };

  if (command === "start") return parseStart(options, required, optional);
  if (command === "act") {
    const [name, ...args] = separator < 0 ? [] : rest.slice(separator + 1);
    if (name === undefined)
      throw new CliExit(2, "walk act: error: an agent-browser command must follow --");
    return {
      command,
      visit: required("--visit"),
      redact: options.get("--redact") === true,
      look: options.get("--look") === true,
      browserCommand: [name, ...args],
    };
  }
  if (command === "pick")
    return {
      command,
      visit: required("--visit"),
      among: integer("--among", required("--among"), 1, Number.MAX_SAFE_INTEGER),
    };
  if (command === "stop" || command === "frames")
    return { command, visit: required("--visit") };
  if (command === "highlights")
    return { command, clips: required("--clips"), out: required("--out") };

  throw new CliExit(2, `walk: error: unknown command '${command}'\n${USAGE}`);
}

function parseStart(
  options: ReadonlyMap<string, string | true>,
  required: (name: string) => string,
  optional: (name: string) => string | null,
): WalkArguments {
  const device = optional("--device");
  const viewportText = optional("--viewport");
  const cdp = optional("--cdp");
  const network = optional("--network");
  const seed = optional("--seed");
  if (device !== null && viewportText !== null)
    throw new CliExit(2, "walk start: error: --device and --viewport are exclusive");
  if (cdp !== null && device !== null)
    throw new CliExit(
      2,
      "walk start: error: --device needs a browser the recorder launches, because taps miss their targets in an attached one; drop --cdp",
    );
  if (network !== null && network !== "slow")
    throw new CliExit(2, `walk start: error: --network accepts only 'slow'`);
  const size = viewportText === null ? null : /^(\d+)x(\d+)$/.exec(viewportText);
  if (viewportText !== null && size === null)
    throw new CliExit(2, "walk start: error: --viewport must be <width>x<height>");

  return {
    command: "start",
    name: required("--visit"),
    out: required("--out"),
    url: required("--url"),
    device,
    viewport:
      size === null ? null : { width: Number(size[1]), height: Number(size[2]) },
    seed: seed === null ? null : integer("--seed", seed, 0, MAX_SEED),
    network: network === "slow" ? "slow" : "default",
    cold: options.get("--cold") === true,
    cdp,
    redact: options.get("--redact") === true,
  };
}

function readOptions(tokens: readonly string[]): Map<string, string | true> {
  const options = new Map<string, string | true>();
  const queue = [...tokens];
  for (let token = queue.shift(); token !== undefined; token = queue.shift()) {
    if (!token.startsWith("--"))
      throw new CliExit(2, `walk: error: unexpected argument '${token}'`);
    if (FLAGS.has(token)) {
      options.set(token, true);
      continue;
    }
    const value = queue.shift();
    if (value === undefined || value.startsWith("--"))
      throw new CliExit(2, `walk: error: ${token} expects a value`);
    options.set(token, value);
  }

  return options;
}

function integer(name: string, raw: string, min: number, max: number): number {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < min || value > max)
    throw new CliExit(2, `walk: error: ${name} must be an integer in [${min}, ${max}]`);

  return value;
}

/* v8 ignore next */
if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
