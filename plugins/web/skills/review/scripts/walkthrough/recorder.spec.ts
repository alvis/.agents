import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

const WALK = join(import.meta.dirname, "walk.ts");

// answers each batch command the way agent-browser 0.45 shapes its JSON
const FAKE_AGENT_BROWSER = `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const commands = JSON.parse(await Bun.stdin.text());
appendFileSync(process.env.WALK_FAKE_LOG, JSON.stringify(commands) + "\\n");
appendFileSync(process.env.WALK_FAKE_LOG + ".sessions", (process.env.AGENT_BROWSER_SESSION ?? "shared") + "\\n");
if (commands.some((command) => command.join(" ").startsWith(process.env.WALK_FAKE_FAIL ?? "\0"))) {
  console.error("scripted failure of " + commands.flat().join(" "));
  process.exit(1);
}
const answer = (command) => {
  const source = command[1] ?? "";
  if (command[0] === "eval" && source.includes("__walkthroughTapMarker")) return { result: { installed: true } };
  if (command[0] === "eval" && source.includes("settled_at")) return { result: { x: 0, y: 478, settled_at: Date.now() } };
  if (command[0] === "eval" && source.includes("scrollX")) return { result: { x: 0, y: 0 } };
  if (command[0] === "scroll") return { scrolled: false, x: 0, y: 0 };
  if (command[0] === "eval" && source.includes("getEntriesByType"))
    return { result: { url: "http://fixture/", time_origin: Date.now() - 20, load: 10, shifts: [], taps: [{ at: Date.now() - 5, x: 5, y: 6 }] } };
  if (command[0] === "eval") return { result: true };
  if (command[0] === "console" && command.length === 1) return { messages: [{ type: "error", text: readFileSync(process.env.WALK_FAKE_LOG, "utf8").includes("hunter2") ? "boom hunter2" : "boom" }] };
  if (command[0] === "fill") return { filled: true };
  if (command[0] === "screenshot") {
    require("node:fs").writeFileSync(command[1], "");
    return { path: command[1] };
  }
  return {};
};
console.log(JSON.stringify(commands.map((command) => ({ command, success: true, error: null, result: answer(command) }))));
`;

/** builds a PATH whose agent-browser and ffprobe are scripted */
function fakeEnvironment(): { env: NodeJS.ProcessEnv; root: string } {
  const root = mkdtempSync(join(tmpdir(), "walk-recorder-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "agent-browser"), FAKE_AGENT_BROWSER);
  writeFileSync(join(bin, "ffprobe"), "#!/bin/sh\necho 3.5\n");
  chmodSync(join(bin, "agent-browser"), 0o755);
  chmodSync(join(bin, "ffprobe"), 0o755);
  return {
    root,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      WALK_FAKE_LOG: join(root, "commands.log"),
    },
  };
}

/** runs walk.ts with the scripted environment */
function walk(args: readonly string[], env: NodeJS.ProcessEnv): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [WALK, ...args], { env, encoding: "utf8", timeout: 15_000 });
}

describe("cmd:walk", () => {
  it("should record a start, act, pick, stop run on the visit timeline", () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");

    const start = walk(
      ["start", "--visit", "phone", "--out", out, "--url", "http://fixture/", "--device", "iPhone 14", "--seed", "9"],
      env,
    );
    const visit = join(out, "phone");
    const act = walk(["act", "--visit", visit, "--redact", "--", "fill", "#pw", "hunter2"], env);
    const scroll = walk(["act", "--visit", visit, "--", "scroll", "down", "600"], env);
    const pick = walk(["pick", "--visit", visit, "--among", "4"], env);
    const stop = walk(["stop", "--visit", visit], env);

    expect([start.status, act.status, scroll.status, pick.status, stop.status]).toEqual([0, 0, 0, 0, 0]);
    expect(start.stdout).toBe(`${visit}\n`);
    expect(JSON.parse(String(scroll.stdout))).toEqual({ scrolled: true, x: 0, y: 478 });
    const log = readFileSync(join(visit, "log.jsonl"), "utf8");
    expect(log).not.toContain("hunter2");
    const events = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; offset: number; command?: string[] });
    const acts = events.filter(({ event }) => event === "act");
    expect(events.map(({ event }) => event).toSorted()).toEqual(
      [
        "start",
        ...["act", "navigation", "tap", "console_error"],
        ...["act", "navigation", "tap", "console_error"],
        ...["act", "scroll_settled", "navigation", "tap", "console_error"],
        "pick",
        "stop",
      ].toSorted(),
    );
    expect(events.every((entry, index) => index === 0 || entry.offset >= (events[index - 1]?.offset ?? 0))).toBe(true);
    expect(acts[1]).toEqual(
      expect.objectContaining({
        command: ["fill", "[redacted]", "[redacted]"],
        console_errors: 1,
        failed_requests: 0,
        layout_shifts: 0,
      }),
    );
    expect(JSON.parse(readFileSync(join(visit, "visit.json"), "utf8"))).toEqual(
      expect.objectContaining({ seed: 9, picks: 1, video_duration: 3.5, device: "iPhone 14" }),
    );
    expect(readFileSync(join(root, "commands.log"), "utf8")).toContain('["record","start"');
  }, 30_000);

  it("should return a numbered screenshot of the settled screen when asked to look", () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");
    walk(["start", "--visit", "desk", "--out", out, "--url", "http://fixture/", "--viewport", "1440x900"], env);
    const visit = join(out, "desk");

    const first = walk(["act", "--visit", visit, "--look", "--", "click", "@e3"], env);
    const second = walk(["act", "--visit", visit, "--look", "--", "fill", "#q", "x"], env);

    expect([first.status, second.status]).toEqual([0, 0]);
    expect(JSON.parse(String(first.stdout))).toEqual({ look: join(visit, "looks", "look-001.png") });
    expect(JSON.parse(String(second.stdout))).toEqual({ filled: true, look: join(visit, "looks", "look-002.png") });
    expect(readFileSync(join(root, "commands.log"), "utf8")).toContain(
      JSON.stringify([["screenshot", join(visit, "looks", "look-002.png")]]),
    );
  }, 30_000);

  it("should give each visit its own browser and close it when the visit stops", () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");
    const start = (name: string): void => {
      walk(["start", "--visit", name, "--out", out, "--url", "http://fixture/", "--viewport", "1440x900"], env);
    };
    const sessionOf = (name: string): string =>
      (JSON.parse(readFileSync(join(out, name, "visit.json"), "utf8")) as { session: string }).session;
    start("one");
    start("two");

    const stop = walk(["stop", "--visit", join(out, "one")], env);
    const late = walk(["act", "--visit", join(out, "one"), "--", "click", "@e1"], env);

    expect(sessionOf("one")).not.toBe(sessionOf("two"));
    expect(new Set(readFileSync(join(root, "commands.log.sessions"), "utf8").trim().split("\n"))).toEqual(
      new Set([sessionOf("one"), sessionOf("two")]),
    );
    expect(stop.status).toBe(0);
    expect(readFileSync(join(root, "commands.log"), "utf8").trim().split("\n").at(-1)).toBe('[["close"]]');
    expect(late.status).toBe(1);
  }, 30_000);

  it("should leave an attached browser open for its owner", () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");
    walk(["start", "--visit", "v", "--out", out, "--url", "http://fixture/", "--cdp", "9222"], env);

    walk(["stop", "--visit", join(out, "v")], env);

    expect(readFileSync(join(root, "commands.log"), "utf8")).not.toContain('["close"]');
  }, 30_000);

  it.each(["record start", "open"])(
    "should close its own browser and free the visit name when %s fails",
    (failing) => {
      const { env, root } = fakeEnvironment();
      const args = ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"];

      const failed = walk(args, { ...env, WALK_FAKE_FAIL: failing });
      const closing = readFileSync(join(root, "commands.log"), "utf8").trim().split("\n").at(-1);
      const retried = walk(args, env);

      expect(failed.status).toBe(1);
      expect(closing).toBe('[["close"]]');
      expect(retried.status).toBe(0);
    },
    30_000,
  );

  it("should still end the visit and close its browser when the recording fails to stop", () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    const stop = walk(["stop", "--visit", visit], { ...env, WALK_FAKE_FAIL: "record stop" });

    expect(stop.status).toBe(1);
    expect(stop.stderr).toContain("walk this visit again");
    expect(readFileSync(join(root, "commands.log"), "utf8").trim().split("\n").at(-1)).toBe('[["close"]]');
    expect(JSON.parse(readFileSync(join(visit, "visit.json"), "utf8"))).toEqual(
      expect.objectContaining({ stopped_at: expect.any(String), network_hold_pid: null }),
    );
  }, 30_000);

  it("should keep a dash-led secret and a tokened address out of everything it writes", () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    walk(
      ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/in?token=t0ps3cret", "--redact"],
      env,
    );

    const act = walk(["act", "--visit", visit, "--redact", "--", "fill", "@e4", "-Xy7secret"], {
      ...env,
      WALK_FAKE_FAIL: "fill",
    });

    expect(act.status).toBe(1);
    const written = ["log.jsonl", "visit.json"].map((file) => readFileSync(join(visit, file), "utf8")).join("");
    expect(written).toContain("http://fixture/in?[redacted]");
    expect(written).toContain('"outcome":"failed"');
    expect(written).not.toMatch(/Xy7secret|t0ps3cret/);
  }, 30_000);

  it("should refuse an output directory inside a working tree", () => {
    const { env, root } = fakeEnvironment();
    mkdirSync(join(root, ".jj"));

    const start = walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    expect(start.status).toBe(1);
    expect(start.stdout).toBe("");
  });
});
