import { spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

// stands in for Playwright, so the picture bookkeeping is tested without a browser. it loads the page's address and the
// icon over HTTP as a browser would, and each picture holds its second and a version read from the project, which a
// test changes to stand for an edited film.
const PLAYWRIGHT = `
import { readFileSync } from 'node:fs';
const newPage = async () => {
  const handlers = {};
  let drawn = 0;
  const load = async (url) => {
    const { status } = await fetch(url);
    handlers.response({ status: () => status, url: () => url });
  };
  return {
    on: (event, handler) => { handlers[event] = handler; },
    goto: async (url) => {
      await load(url);
      await load(new URL('/favicon.ico', url).href);
      if (url.includes('texture=')) await load(new URL('/missing.png', url).href);
    },
    waitForFunction: async () => {},
    evaluate: async (_, [seconds]) => {
      const film = readFileSync('version.txt', 'utf8');
      const state = film === 'unstable' ? drawn++ : '';
      return 'data:,' + Buffer.from(film + ' ' + seconds + state).toString('base64');
    },
  };
};
export const chromium = { launch: async () => ({ newPage, close: async () => {} }) };
`;

// stands in for ffmpeg and writes down what it was asked to do
const FFMPEG = `#!/usr/bin/env node
require('node:fs').appendFileSync('joins.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
`;

/** a film project in a temporary folder */
interface Project {
  /** runs the renderer there */
  readonly render: (
    ...args: string[]
  ) => Promise<{ status: number | null; output: string }>;
  /** reads the pictures by file name */
  readonly pictures: () => Record<string, string>;
  /** reads the arguments of every ffmpeg run that joined pictures */
  readonly joins: () => string[][];
  /** changes what every later picture shows */
  readonly edit: (version: string) => void;
}

/**
 * creates a film project with a copy of the renderer, removed after the test.
 * @returns its handles
 */
function createProject(): Project {
  const root = mkdtempSync(join(tmpdir(), "render-frames-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const library = join(root, "node_modules/playwright");
  mkdirSync(library, { recursive: true });
  writeFileSync(
    join(library, "package.json"),
    '{ "name": "playwright", "type": "module", "exports": "./index.js" }',
  );
  writeFileSync(join(library, "index.js"), PLAYWRIGHT);
  writeFileSync(join(root, "film.html"), "");
  writeFileSync(join(root, "version.txt"), "v1");
  copyFileSync(
    join(import.meta.dirname, "render-frames.mjs"),
    join(root, "render-frames.mjs"),
  );
  const programs = join(root, "bin");
  mkdirSync(programs);
  writeFileSync(join(programs, "ffmpeg"), FFMPEG, { mode: 0o755 });
  const folder = join(root, "out/frames");
  return {
    render: async (...args) =>
      new Promise((resolve) => {
        const run = spawn("node", ["render-frames.mjs", ...args], {
          cwd: root,
          env: { ...process.env, PATH: `${programs}:${process.env.PATH}` },
        });
        let output = "";
        run.stdout.on("data", (text) => (output += text));
        run.stderr.on("data", (text) => (output += text));
        run.on("close", (status) => resolve({ status, output }));
      }),
    pictures: () =>
      Object.fromEntries(
        readdirSync(folder)
          .filter((name) => name.endsWith(".jpg"))
          .toSorted()
          .map((name) => [
            Number.parseInt(name, 10),
            readFileSync(join(folder, name), "utf8"),
          ]),
      ),
    joins: () =>
      readFileSync(join(root, "joins.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[])
        .filter(([first]) => first !== "-version"),
    edit: (version) => writeFileSync(join(root, "version.txt"), version),
  };
}

const FILM = ["film.html", "--to", "2", "--fps", "2"];

describe("cmd:render-frames", () => {
  it("should draw every picture at its own second without a complaint", async () => {
    const project = createProject();

    const result = await project.render(...FILM);

    expect(result.status).toBe(0);
    expect(result.output).not.toContain("[page]");
    expect(project.pictures()).toEqual({
      0: "v1 0",
      1: "v1 0.5",
      2: "v1 1",
      3: "v1 1.5",
    });
  });

  it("should go on from the pictures that exist", async () => {
    const project = createProject();
    await project.render(...FILM);
    project.edit("v2");

    const result = await project.render(...FILM);

    expect(result.status).toBe(0);
    expect(new Set(Object.values(project.pictures()))).toContain("v1 0");
    expect(JSON.stringify(project.pictures())).not.toContain("v2");
  });

  it("should draw everything again with --fresh", async () => {
    const project = createProject();
    await project.render(...FILM);
    project.edit("v2");

    await project.render(...FILM, "--fresh");

    expect(JSON.stringify(project.pictures())).not.toContain("v1");
  });

  it("should draw only the seconds named by --redraw again", async () => {
    const project = createProject();
    await project.render(...FILM);
    project.edit("v2");

    const result = await project.render(...FILM, "--redraw", "0-0.5,1-1.5");

    expect(result.status).toBe(0);
    expect(project.pictures()).toEqual({
      0: "v2 0",
      1: "v1 0.5",
      2: "v2 1",
      3: "v1 1.5",
    });
  });

  it("should redraw the last picture that starts inside the range", async () => {
    const project = createProject();
    await project.render(...FILM);
    project.edit("v2");

    await project.render(...FILM, "--redraw", "0.4-1.1");

    expect(project.pictures()).toEqual({
      0: "v1 0",
      1: "v2 0.5",
      2: "v2 1",
      3: "v1 1.5",
    });
  });

  it("should number redrawn seconds from the start of the film", async () => {
    const project = createProject();
    const late = ["film.html", "--from", "10", "--to", "12", "--fps", "2"];
    await project.render(...late);
    project.edit("v2");

    await project.render(...late, "--redraw", "11-11.5");

    expect(project.pictures()).toEqual({
      0: "v1 10",
      1: "v1 10.5",
      2: "v2 11",
      3: "v1 11.5",
    });
  });

  it("should refuse a folder that holds another range and keep its pictures", async () => {
    const project = createProject();
    await project.render(...FILM);

    const result = await project.render("film.html", "--to", "1", "--fps", "2");

    expect(result.status).toBe(1);
    expect(result.output).toContain("made with other settings");
    expect(Object.keys(project.pictures())).toHaveLength(4);
  });

  it("should cut the sound and the length to the drawn seconds", async () => {
    const project = createProject();
    const late = ["film.html", "--from", "10", "--to", "12", "--fps", "2"];

    await project.render(...late, "--out", "cut/a.mp4", "--audio", "film.html");

    const [args] = project.joins();
    const at = (flag: string): string => args![args!.indexOf(flag) + 1]!;
    expect(at("-ss")).toBe("10");
    expect(at("-t")).toBe("2");
    expect(at("-framerate")).toBe("2");
    expect(args!.at(-1)).toBe("cut/a.mp4");
  });

  it("should give a sheet enough rows for every picture it shows", async () => {
    const project = createProject();
    const sheet = ["--sheet", "s.jpg", "--cols", "2", "--every", "1"];

    await project.render("film.html", "--to", "2.5", "--fps", "2", ...sheet);

    expect(project.joins()[0]!.join(" ")).toContain("tile=2x3");
  });

  it("should name a file the page could not load", async () => {
    const project = createProject();

    const result = await project.render(
      "film.html?texture=1",
      ...FILM.slice(1),
    );

    expect(result.output).toMatch(/\[page\] 404 http.*\/missing\.png/);
  });

  it("should pass a check when the same seconds give the same pictures", async () => {
    const project = createProject();

    const result = await project.render("film.html", "--check", "1,3,2");

    expect(result).toEqual({
      status: 0,
      output: "same pictures at 1, 3, 2 s\n",
    });
  });

  it("should fail a check when a picture depends on the one before", async () => {
    const project = createProject();
    project.edit("unstable");

    const result = await project.render("film.html", "--check", "1,3,2");

    expect(result.status).toBe(1);
    expect(result.output).toContain("differs at 1, 2 s");
  });

  it.each([
    ["no such page", ["other.html", "--to", "1"]],
    ["--to is required", ["film.html"]],
    ["--to must be at least one picture", ["film.html", "--to", "0"]],
    [
      "--fps must be a number above 0",
      ["film.html", "--to", "1", "--fps", "0"],
    ],
    ["--width must be an even", ["film.html", "--to", "1", "--width", "641"]],
    ["--height must be an even", ["film.html", "--to", "1", "--height", "x"]],
    ["--every must be a whole", ["film.html", "--to", "1", "--every", "0"]],
    ["no such sound: none.mp3", [...FILM, "--audio", "none.mp3"]],
    ["--check must be seconds", ["film.html", "--check", "1,abc"]],
    ["--check must be seconds", ["film.html", "--check", "1,,2"]],
    ["--crop must be w:h:x:y", [...FILM, "--crop", "10:10"]],
    ["--redraw must be ranges", [...FILM, "--redraw", "1"]],
    ["--redraw must be ranges", [...FILM, "--redraw", "1-3"]],
    ["--redraw must be ranges", [...FILM, "--redraw", "1.5-1"]],
    ["holds no picture", [...FILM, "--redraw", "0.1-0.4"]],
    ["leave out --redraw", [...FILM, "--fresh", "--redraw", "0-1"]],
    ["Unknown option", [...FILM, "--frehs"]],
  ])("should stop before drawing: %s", async (message, args) => {
    const project = createProject();

    const result = await project.render(...args);

    expect(result.status).toBe(1);
    expect(result.output).toContain(message);
    expect(() => project.pictures()).toThrow("ENOENT");
  });
});
