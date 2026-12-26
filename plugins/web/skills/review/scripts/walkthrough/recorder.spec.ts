import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { scratchDirectory, serveDevTools, useTools } from "./spec-harness";
import { main } from "./walk";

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
if (process.env.WALK_FAKE_SILENT) process.exit(0);
const answer = (command) => {
  const source = command[1] ?? "";
  if (process.env.WALK_FAKE_BLANK) return { result: "nothing measurable" };
  if (command[0] === "eval" && source === "devicePixelRatio") return { result: Number(process.env.WALK_FAKE_RATIO ?? 1) };
  if (command.join(" ") === "get cdp-url") return { cdpUrl: process.env.WALK_FAKE_CDP };
  if (command.join(" ") === "tab list") return { tabs: JSON.parse(process.env.WALK_FAKE_TABS ?? "[]") };
  if (command.join(" ") === "get box #buy") return { x: 100, y: 40, width: 60, height: 20 };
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

/** puts the scripted agent-browser and ffprobe on PATH and names the log of what they ran */
function fakeEnvironment(ffprobe = "#!/bin/sh\necho 3.5\n"): {
  readonly env: Readonly<Record<string, string>>;
  readonly root: string;
} {
  useTools({ "agent-browser": FAKE_AGENT_BROWSER, ffprobe });
  const root = scratchDirectory();

  return { root, env: { WALK_FAKE_LOG: join(root, "commands.log") } };
}

/** reads the commands agent-browser was given, one batch per line */
function commandsOf(root: string): string[] {
  return readFileSync(join(root, "commands.log"), "utf8").trim().split("\n");
}

/** reads the events of a visit's log */
function eventsOf(visit: string): Array<Readonly<Record<string, unknown>>> {
  return readFileSync(join(visit, "log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Readonly<Record<string, unknown>>);
}

/** what one walk.ts invocation printed and returned */
interface WalkResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** runs one walk.ts invocation in this process with the scripted environment */
async function walk(args: readonly string[], env: Readonly<Record<string, string>>): Promise<WalkResult> {
  // the recorder hands these to agent-browser through its own environment, which a new process would start without
  for (const name of ["AGENT_BROWSER_SESSION", "AGENT_BROWSER_ARGS", "WALK_FAKE_FAIL", "WALK_FAKE_BLANK", "WALK_FAKE_SILENT"])
    vi.stubEnv(name, undefined);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const lines = { stdout: "", stderr: "" };
  vi.spyOn(console, "log").mockImplementation((line) => void (lines.stdout += `${line}\n`));
  vi.spyOn(console, "error").mockImplementation((line) => void (lines.stderr += `${line}\n`));
  const status = await main(args);

  return { status, ...lines };
}

describe("cmd:walk", () => {
  it("should record a start, act, pick, stop run on the visit timeline", async () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");

    const start = await walk(
      ["start", "--visit", "phone", "--out", out, "--url", "http://fixture/", "--device", "iPhone 14", "--seed", "9"],
      env,
    );
    const visit = join(out, "phone");
    const act = await walk(["act", "--visit", visit, "--redact", "--", "fill", "#pw", "hunter2"], env);
    const scroll = await walk(["act", "--visit", visit, "--", "scroll", "down", "600"], env);
    const pick = await walk(["pick", "--visit", visit, "--among", "4"], env);
    const stop = await walk(["stop", "--visit", visit], env);

    expect([start.status, act.status, scroll.status, pick.status, stop.status]).toEqual([0, 0, 0, 0, 0]);
    expect(start.stdout).toBe(`${visit}\n`);
    expect(JSON.parse(scroll.stdout)).toEqual({ scrolled: true, x: 0, y: 478 });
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

  it("should return a numbered screenshot of the settled screen when asked to look", async () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");
    await walk(["start", "--visit", "desk", "--out", out, "--url", "http://fixture/", "--viewport", "1440x900"], env);
    const visit = join(out, "desk");

    const first = await walk(["act", "--visit", visit, "--look", "--", "click", "@e3"], env);
    const second = await walk(["act", "--visit", visit, "--look", "--", "fill", "#q", "x"], env);

    expect([first.status, second.status]).toEqual([0, 0]);
    expect(JSON.parse(first.stdout)).toEqual({ look: join(visit, "looks", "look-001.png") });
    expect(JSON.parse(second.stdout)).toEqual({ filled: true, look: join(visit, "looks", "look-002.png") });
    expect(readFileSync(join(root, "commands.log"), "utf8")).toContain(
      JSON.stringify([["screenshot", join(visit, "looks", "look-002.png")]]),
    );
  }, 30_000);

  it("should give each visit its own browser and close it when the visit stops", async () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");
    const start = async (name: string): Promise<void> => {
      await walk(["start", "--visit", name, "--out", out, "--url", "http://fixture/", "--viewport", "1440x900"], env);
    };
    const sessionOf = (name: string): string =>
      (JSON.parse(readFileSync(join(out, name, "visit.json"), "utf8")) as { session: string }).session;
    await start("one");
    await start("two");

    const stop = await walk(["stop", "--visit", join(out, "one")], env);
    const late = await walk(["act", "--visit", join(out, "one"), "--", "click", "@e1"], env);

    expect(sessionOf("one")).not.toBe(sessionOf("two"));
    expect(new Set(readFileSync(join(root, "commands.log.sessions"), "utf8").trim().split("\n"))).toEqual(
      new Set([sessionOf("one"), sessionOf("two")]),
    );
    expect(stop.status).toBe(0);
    expect(commandsOf(root).at(-1)).toBe('[["close"]]');
    expect(late.status).toBe(1);
  }, 30_000);

  it("should leave an attached browser open for its owner", async () => {
    const { env, root } = fakeEnvironment();
    const out = join(root, "walks");
    await walk(["start", "--visit", "v", "--out", out, "--url", "http://fixture/", "--cdp", "9222"], env);

    await walk(["stop", "--visit", join(out, "v")], env);

    expect(readFileSync(join(root, "commands.log"), "utf8")).not.toContain('["close"]');
    expect(readFileSync(join(out, "v", "visit.json"), "utf8")).not.toContain("9222");
  }, 30_000);

  it.each(["record start", "open"])(
    "should close its own browser and free the visit name when %s fails",
    async (failing) => {
      const { env, root } = fakeEnvironment();
      const args = ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"];

      const failed = await walk(args, { ...env, WALK_FAKE_FAIL: failing });
      const closing = commandsOf(root).at(-1);
      const retried = await walk(args, env);

      expect(failed.status).toBe(1);
      expect(closing).toBe('[["close"]]');
      expect(retried.status).toBe(0);
    },
    30_000,
  );

  it("should still end the visit and close its browser when the recording fails to stop", async () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    const stop = await walk(["stop", "--visit", visit], { ...env, WALK_FAKE_FAIL: "record stop" });

    expect(stop.status).toBe(1);
    expect(stop.stderr).toContain("walk this visit again");
    expect(commandsOf(root).at(-1)).toBe('[["close"]]');
    expect(JSON.parse(readFileSync(join(visit, "visit.json"), "utf8"))).toEqual(
      expect.objectContaining({ stopped_at: expect.any(String), network_hold_pid: null }),
    );
  }, 30_000);

  it("should keep a dash-led secret and a tokened address out of everything it writes", async () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    await walk(
      ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/invite/t0ps3cret", "--redact"],
      env,
    );

    const act = await walk(["act", "--visit", visit, "--redact", "--", "fill", "@e4", "-Xy7secret"], {
      ...env,
      WALK_FAKE_FAIL: "fill",
    });

    expect(act.status).toBe(1);
    const written = ["log.jsonl", "visit.json"].map((file) => readFileSync(join(visit, file), "utf8")).join("");
    expect(written).toContain("http://fixture/[redacted]");
    expect(written).toContain('"outcome":"failed"');
    expect(written).not.toMatch(/Xy7secret|t0ps3cret/);
  }, 30_000);

  it("should close the browser on a second stop when the first could not", async () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    const first = await walk(["stop", "--visit", visit], { ...env, WALK_FAKE_FAIL: "close" });
    const second = await walk(["stop", "--visit", visit], env);

    expect([first.status, second.status]).toEqual([1, 0]);
    const commands = commandsOf(root);
    expect(commands.filter((line) => line.includes('"stop"'))).toHaveLength(1);
    expect(commands.at(-1)).toBe('[["close"]]');
  }, 30_000);

  it("should refuse a name that another visit already uses", async () => {
    const { env, root } = fakeEnvironment();
    const args = ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"];
    await walk(args, env);

    const again = await walk(args, env);

    expect(again.status).toBe(1);
    expect(again.stderr).toContain("visit already exists");
    expect(existsSync(join(root, "walks", "v", "visit.json"))).toBe(true);
  }, 30_000);

  it("should relaunch the browser at a phone's own scale, keeping the caller's launch arguments", async () => {
    const { env, root } = fakeEnvironment();

    await walk(
      ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/", "--device", "iPhone 14"],
      { ...env, WALK_FAKE_RATIO: "3", AGENT_BROWSER_ARGS: "--lang=en" },
    );

    expect(process.env.AGENT_BROWSER_ARGS).toBe("--lang=en\n--force-device-scale-factor=3");
    expect(commandsOf(root).filter((line) => line.includes('"device"'))).toHaveLength(2);
    expect(JSON.parse(readFileSync(join(root, "walks", "v", "visit.json"), "utf8"))).toEqual(
      expect.objectContaining({ forced_scale_factor: 3 }),
    );
  }, 30_000);

  it("should clear the cache of the active page and throttle it until the visit stops", async () => {
    const { env, root } = fakeEnvironment();
    const { host, received } = serveDevTools([
      { id: "background", type: "page" },
      { id: "active", type: "page" },
    ]);
    const visit = join(root, "walks", "v");
    const args = ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"];

    const start = await walk([...args, "--cold", "--network", "slow"], {
      ...env,
      WALK_FAKE_CDP: `ws://${host}/devtools/browser/x`,
      WALK_FAKE_TABS: '[{"targetId":"background"},{"targetId":"active","active":true}]',
    });
    const { network_hold_pid: holder } = JSON.parse(readFileSync(join(visit, "visit.json"), "utf8")) as {
      network_hold_pid: number;
    };
    const throttled = received.map(({ target, method }) => [target, method]);
    const stop = await walk(["stop", "--visit", visit], env);

    expect([start.status, stop.status]).toEqual([0, 0]);
    expect(throttled).toEqual([
      ["active", "Network.enable"],
      ["active", "Network.clearBrowserCache"],
      ["active", "Network.enable"],
      ["active", "Network.emulateNetworkConditions"],
    ]);
    await vi.waitFor(() => expect(() => process.kill(holder, 0)).toThrow(), 5000);
  }, 30_000);

  it("should stop a slow visit whose network holder already exited", async () => {
    const { env, root } = fakeEnvironment();
    const { host } = serveDevTools([{ id: "only", type: "page" }]);
    const visit = join(root, "walks", "v");
    await walk(
      ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/", "--network", "slow", "--cdp", `http://${host}`],
      env,
    );
    const { network_hold_pid: holder } = JSON.parse(readFileSync(join(visit, "visit.json"), "utf8")) as {
      network_hold_pid: number;
    };
    process.kill(holder, "SIGKILL");
    await vi.waitFor(() => expect(() => process.kill(holder, 0)).toThrow(), 5000);

    const stop = await walk(["stop", "--visit", visit], env);

    expect(stop.status).toBe(0);
  }, 30_000);

  it("should not start a cold visit in a browser that reports no DevTools address", async () => {
    const { env, root } = fakeEnvironment();

    const start = await walk(
      ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/", "--cold"],
      env,
    );

    expect(start.status).toBe(1);
    expect(start.stderr).toContain("DevTools address");
    expect(existsSync(join(root, "walks", "v"))).toBe(false);
  }, 30_000);

  it("should leave an attached browser open when a cold visit cannot start in it", async () => {
    const { env, root } = fakeEnvironment();
    const { host, received } = serveDevTools([{ id: "only", type: "page" }]);

    const start = await walk(
      ["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/", "--cold", "--cdp", `http://${host}`],
      { ...env, WALK_FAKE_FAIL: "record start" },
    );

    expect(start.status).toBe(1);
    expect(received.map(({ method }) => method)).toEqual(["Network.enable", "Network.clearBrowserCache"]);
    expect(commandsOf(root)).not.toContain('[["close"]]');
  }, 30_000);

  it("should pass on a command it cannot measure or get an answer from", async () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    const act = await walk(["act", "--visit", visit, "--", "click"], { ...env, WALK_FAKE_SILENT: "1" });

    expect(act).toEqual({ status: 0, stdout: "null\n", stderr: "" });
    expect(commandsOf(root)).toContain('[["click"]]');
  }, 30_000);

  it("should ring the middle of a target it can measure before clicking it", async () => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    await walk(["act", "--visit", visit, "--", "click", "#buy"], env);

    const commands = commandsOf(root);
    const ring = commands.findIndex((line) => line.includes("mark(130, 50)"));
    expect(ring).toBeGreaterThan(-1);
    expect(commands.indexOf('[["click","#buy"]]')).toBeGreaterThan(ring);
  }, 30_000);

  it("should still act on a page that reports nothing measurable", async () => {
    const { env, root } = fakeEnvironment("#!/bin/sh\nexit 1\n");
    const visit = join(root, "walks", "v");
    await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);
    const blank = { ...env, WALK_FAKE_BLANK: "1" };

    const wheel = await walk(["act", "--visit", visit, "--", "mouse", "wheel", "300"], blank);
    const look = await walk(["act", "--visit", visit, "--look", "--", "get", "title"], blank);
    const noShot = await walk(["act", "--visit", visit, "--look", "--", "get", "title"], {
      ...blank,
      WALK_FAKE_FAIL: "screenshot",
    });
    const stop = await walk(["stop", "--visit", visit], env);

    expect(JSON.parse(wheel.stdout)).toEqual({ scrolled: true, x: 0, y: 0 });
    expect(JSON.parse(look.stdout)).toEqual({
      result: "nothing measurable",
      look: join(visit, "looks", "look-001.png"),
    });
    expect(JSON.parse(noShot.stdout)).toEqual({
      result: "nothing measurable",
      look_error: expect.stringContaining("scripted failure"),
    });
    expect(JSON.parse(stop.stdout)).toEqual(expect.objectContaining({ video_duration: null }));
  }, 30_000);

  it.each([
    [[], "scripted failure"],
    [["--redact"], "[withheld after redacted input]"],
  ])("should log an action whose page could not be read, with %j", async (flags, error) => {
    const { env, root } = fakeEnvironment();
    const visit = join(root, "walks", "v");
    await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    const act = await walk(["act", "--visit", visit, ...flags, "--", "press", "Tab"], {
      ...env,
      WALK_FAKE_FAIL: "eval new Promise(r=>",
    });

    expect(act.status).toBe(0);
    const [pressed, failure] = eventsOf(visit).slice(-2);
    expect(pressed).toEqual(expect.not.objectContaining({ console_errors: expect.anything() }));
    expect(failure).toEqual(
      expect.objectContaining({ event: "collect_failed", error: expect.stringContaining(error) }),
    );
  }, 30_000);

  it("should refuse a visit name that leads into a working tree", async () => {
    const { env, root } = fakeEnvironment();
    mkdirSync(join(root, "repo", ".git"), { recursive: true });

    const start = await walk(["start", "--visit", "../repo/v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    expect(start.status).toBe(1);
    expect(start.stderr).toContain("refusing to write recordings");
  });

  it("should refuse an output directory inside a working tree", async () => {
    const { env, root } = fakeEnvironment();
    mkdirSync(join(root, ".jj"));

    const start = await walk(["start", "--visit", "v", "--out", join(root, "walks"), "--url", "http://fixture/"], env);

    expect(start.status).toBe(1);
    expect(start.stdout).toBe("");
  });
});
