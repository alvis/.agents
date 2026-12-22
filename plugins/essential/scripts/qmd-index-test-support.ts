import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { expect, onTestFinished } from "vitest";

import { preparedTemplate } from "#fixture-template";

const scriptsDir = import.meta.dirname;

/** the collection prefix the sandbox repository's state key yields */
export const PREFIX = "github-com-alvis-agents";

/** the five collections every sandbox gets */
export const OWN = ["docs", "code", "streams", "history", "memory"].map((s) => `${PREFIX}-${s}`);

// each wait polls a log every 50 ms; 15 s is over ten times the slowest background embed job on a loaded runner
const WAIT_MS = 15_000;

/** each case starts bun, the resolver, git and a fake qmd several times; 30 s leaves wide headroom on a loaded CI runner */
export const CASE_TIMEOUT_MS = 30_000;

// a stand-in for qmd: collections live in a JSON file, an index.sqlite mirrors documents and vectors the way the real index does, and every call is logged, so no test reaches the real index, config or models
const FAKE_QMD = `#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let args = process.argv.slice(2);
const env = process.env;
const pinned = args[0] === "--index" && args[1] === "index";
if (pinned) args = args.slice(2);
const log = (entry) => appendFileSync(env.FAKE_QMD_LOG, JSON.stringify(entry) + "\\n");
log({ args, cwd: process.cwd(), pinned });
// without --index real qmd walks up from its working directory and adopts a project-local config
if (!pinned) {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, ".qmd/index.yml"))) { console.error("used local config " + dir); process.exit(1); }
    const up = join(dir, "..");
    if (up === dir || realpathSync(up) === dir) break;
    dir = realpathSync(up);
  }
}
if (env.FAKE_QMD_FAIL && args[0] === env.FAKE_QMD_FAIL) { console.error("boom"); process.exit(1); }
const stateFile = env.FAKE_QMD_STATE;
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { collections: {}, contexts: {}, vec: [] };
// qmd's own fallbacks for an empty variable
const configDir = env.QMD_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME, ".config"), "qmd");
const indexPath = env.INDEX_PATH || join(env.XDG_CACHE_HOME || join(env.HOME, ".cache"), "qmd", "index.sqlite");
const configFile = join(configDir, "index.yml");
const writeConfig = () => {
  mkdirSync(configDir, { recursive: true });
  const collections = Object.fromEntries(Object.entries(state.collections).map(([n, c]) => [n, { path: c.path, pattern: c.pattern, ...(c.update ? { update: c.update } : {}), ...(c.processor ? { processor: c.processor } : {}) }]));
  writeFileSync(configFile, Bun.YAML.stringify({ collections, models: { embed: "fake-model" } }));
};
if (!existsSync(configFile)) writeConfig();
const save = () => { writeFileSync(stateFile, JSON.stringify(state)); writeConfig(); };
const walk = (dir, rel = "") => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name), rel + e.name + "/") : [rel + e.name]);
};
const docs = (name) => walk(state.collections[name].path).map((p) => name + "/" + p);
const allDocs = () => Object.keys(state.collections).flatMap(docs);
const sync = () => {
  const db = new Database(indexPath, { create: true });
  db.run("PRAGMA busy_timeout = 5000");
  // qmd keeps its index in WAL mode and leaves no -wal or -shm once idle, which a read-only open cannot recreate
  db.run("PRAGMA journal_mode = WAL");
  db.run("DROP TABLE IF EXISTS documents");
  db.run("DROP TABLE IF EXISTS content_vectors");
  db.run("CREATE TABLE documents (collection TEXT, path TEXT, hash TEXT, active INTEGER)");
  db.run("CREATE TABLE content_vectors (hash TEXT, seq INTEGER, model TEXT, total_chunks INTEGER)");
  for (const name of Object.keys(state.collections))
    for (const hash of docs(name)) db.run("INSERT INTO documents VALUES (?,?,?,1)", [name, hash, hash]);
  for (const hash of state.vec) db.run("INSERT INTO content_vectors VALUES (?,0,?,1)", [hash, "fake-model"]);
  db.close();
  // bun keeps the WAL files after close where qmd's node runtime removes them; drop them to match idle qmd
  for (const suffix of ["-wal", "-shm"]) rmSync(indexPath + suffix, { force: true });
};
const [a, b, c] = args;
if (a === "--help") console.log("qmd help");
else if (a === "collection" && b === "list") {
  if (env.FAKE_QMD_GARBAGE_LIST) console.log("something unexpected\\nhappened");
  else if (!Object.keys(state.collections).length) console.log("No collections found. Run 'qmd collection add .' to create one.");
  else {
    console.log("Collections (" + Object.keys(state.collections).length + "):\\n");
    for (const [name, col] of Object.entries(state.collections)) {
      console.log(name + " (qmd://" + name + "/)" + (col.include === false ? " [excluded]" : ""));
      console.log("  Pattern:  " + col.pattern);
      console.log("  Files:    " + docs(name).length);
      console.log("  Updated:  0s ago\\n");
    }
  }
} else if (a === "collection" && b === "add") {
  const name = args[args.indexOf("--name") + 1];
  if (state.collections[name]) { console.error("exists"); process.exit(1); }
  state.collections[name] = { path: realpathSync(c), pattern: args[args.indexOf("--mask") + 1] };
  save();
} else if (a === "collection" && b === "remove") {
  delete state.collections[c]; delete state.contexts[c]; save();
} else if (a === "collection" && b === "include") {
  state.collections[c].include = true; save();
} else if (a === "context" && b === "add") {
  state.contexts[c.replace("qmd://", "").replace(/\\/$/, "")] = args.slice(3).join(" "); save();
} else if (a === "context" && b === "list") {
  console.log("Configured Contexts\\n");
  for (const [name, text] of Object.entries(state.contexts)) console.log(name + "\\n  / (root)\\n    " + text + "\\n");
} else if (a === "update") {
  // the real CLI update has no collection filter and would rescan every collection, so the script must never call it
  log({ args: ["update-cli"] });
  console.error("bare qmd update is not allowed");
  process.exit(1);
} else if (a === "__sync") {
  // the fake package asks for an index refresh here
} else if (a === "status") {
  const total = allDocs().length;
  const pending = allDocs().filter((d) => !state.vec.includes(d)).length;
  console.log("Documents\\n  Total:    " + total + " files indexed\\n  Vectors:  " + state.vec.length + " embedded");
  if (pending > 0) console.log("  Pending:  " + pending + " need embedding (run 'qmd embed')");
} else if (a === "embed") {
  // the first embed of a job holds until the test creates the release file; 15 s ends a job whose test never releases it
  const held = stateFile + ".held";
  if (env.FAKE_EMBED_RELEASE && !existsSync(held)) {
    writeFileSync(held, "");
    const until = Date.now() + 15000;
    while (!existsSync(env.FAKE_EMBED_RELEASE) && Date.now() < until) await new Promise((done) => setTimeout(done, 20));
  }
  const names = args.includes("-c") ? [args[args.indexOf("-c") + 1]] : Object.keys(state.collections);
  const fresh = JSON.parse(readFileSync(stateFile, "utf8"));
  fresh.vec = [...new Set([...fresh.vec, ...names.flatMap(docs)])];
  writeFileSync(stateFile, JSON.stringify(fresh));
  Object.assign(state, fresh);
  // log the step done only after its index refresh, so a test that waits for it never races the refresh
  try { sync(); } catch (e) { console.error("SYNCFAIL " + e.message); process.exit(1); }
  log({ args: ["embed-done", ...names] });
} else { console.error("unknown " + args.join(" ")); process.exit(1); }
if (["collection", "__sync"].includes(a) && (a !== "collection" || ["add", "remove"].includes(b))) { try { sync(); } catch (e) { console.error("SYNCFAIL " + e.message); process.exit(1); } }
`;

// the fake SDK: it records the store options and the scoped update, then asks the fake qmd to refresh its index
const FAKE_SDK = `
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
const log = (entry) => appendFileSync(env.FAKE_QMD_LOG, JSON.stringify(entry) + "\\n");
export async function createStore(options) {
  log({ args: ["createStore"], sdk: options });
  return {
    async update(update) {
      log({ args: ["update"], sdk: { options, update } });
      if (env.FAKE_QMD_FAIL === "update") throw new Error("boom");
      log({ args: ["update-start"] });
      if (env.FAKE_UPDATE_HOLD) await new Promise((done) => setTimeout(done, Number(env.FAKE_UPDATE_HOLD)));
      spawnSync(join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "qmd"), ["--index", "index", "__sync"], { env });
      log({ args: ["update-end"] });
      return {};
    },
    async close() {},
  };
}
`;

/** one logged call of the fake qmd or its SDK */
export interface Call {
  args: string[];
  cwd?: string;
  pinned?: boolean;
  sdk?: { options?: { dbPath: string; configPath: string }; update?: { collections: string[] } };
}

/** the report a qmd-index command prints; which fields it holds depends on its status */
export interface Output {
  status: string;
  reason: string;
  mode: string | null;
  prefix: string;
  sha: string | null;
  collections: { name: string; root: string }[];
  embedding: { started: boolean; running: boolean; pending: number; index_pending: number };
}

/** what the fake qmd remembers between calls */
interface QmdState {
  collections: Record<string, { path: string; pattern: string; include?: boolean }>;
  contexts: Record<string, string>;
  vec: string[];
}

/** one qmd-index run: its exit code, parsed stdout, and stderr */
export interface Run {
  code: number | null;
  out: Output;
  stderr: string;
}

/** the file in a template naming the folder it was built in: the build runs in a staging folder renamed afterwards, so its absolute paths name that folder */
const ORIGIN = ".origin";

/** copies a sandbox folder, then points every absolute path that named the folder it was built in at the copy */
function copyTree(source: string, from: string, to: string): void {
  cpSync(source, to, { recursive: true, verbatimSymlinks: true });
  for (const entry of readdirSync(to, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    // git records no absolute path, and the index holds only collection-relative ones
    if (relative(to, path).split("/").includes(".git") || entry.name.includes(".sqlite")) continue;
    if (entry.isSymbolicLink()) {
      const target = readlinkSync(path);
      if (!target.startsWith(from)) continue;
      rmSync(path);
      symlinkSync(to + target.slice(from.length), path);
    } else if (entry.isFile()) {
      const text = readFileSync(path, "utf8");
      if (text.includes(from)) writeFileSync(path, text.replaceAll(from, to));
    }
  }
}

/** a throwaway home, repository, qmd package and cache, driven through the real qmd-index launcher */
export class Sandbox {
  readonly root: string;
  readonly home: string;
  readonly repo: string;
  readonly stateRoot: string;
  readonly cache: string;
  readonly bin: string;
  readonly shim: string;
  readonly log: string;
  readonly qmdState: string;
  readonly env: NodeJS.ProcessEnv;
  readonly pkg: string;

  constructor(root: string) {
    this.root = root;
    this.home = join(root, "home");
    this.repo = join(root, "repo");
    this.stateRoot = join(this.home, ".agents/states/github.com/alvis/.agents");
    this.cache = join(this.home, ".cache");
    this.bin = join(root, "bin");
    this.shim = join(root, "shim");
    this.log = join(root, "calls.log");
    this.qmdState = join(root, "qmd-state.json");
    this.pkg = join(root, "pkg/@tobilu/qmd");
    this.env = {
      PATH: `${this.bin}:${this.shim}:/usr/bin:/bin`,
      HOME: this.home,
      XDG_CACHE_HOME: this.cache,
      XDG_CONFIG_HOME: join(this.home, ".config"),
      QMD_CONFIG_DIR: join(this.home, ".config/qmd"),
      QMD_INDEX_LOCK_WAIT_MS: "1500",
      INDEX_PATH: join(this.cache, "qmd/index.sqlite"),
      FAKE_QMD_STATE: this.qmdState,
      FAKE_QMD_LOG: this.log,
    };
  }

  /** lays out a fresh sandbox in the given empty folder */
  static build(root: string): Sandbox {
    const sandbox = new Sandbox(root);
    mkdirSync(join(sandbox.stateRoot, "works/demo"), { recursive: true });
    mkdirSync(sandbox.bin);
    mkdirSync(sandbox.shim);
    writeFileSync(join(sandbox.stateRoot, "overview.mdcx"), "# Overview\n");
    writeFileSync(join(sandbox.stateRoot, "works/demo/state.mdcx"), "# State\n");
    writeFileSync(sandbox.log, "");
    // a PATH without the real qmd or jj: only the tools the script itself needs
    for (const tool of ["git", "jq", "bun", "node"]) {
      const found = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      symlinkSync(found, join(sandbox.shim, tool));
    }
    const models = join(sandbox.cache, "qmd/models");
    mkdirSync(models, { recursive: true });
    writeFileSync(join(models, "hf_embeddinggemma-300M-Q8_0.gguf"), "");
    // the package layout the script resolves: PATH holds a symlink to <pkg>/bin/qmd, and <pkg>/dist/index.js is the SDK
    mkdirSync(join(sandbox.pkg, "bin"), { recursive: true });
    mkdirSync(join(sandbox.pkg, "dist"));
    writeFileSync(join(sandbox.pkg, "package.json"), '{"type":"module"}');
    writeFileSync(join(sandbox.pkg, "bin/qmd"), FAKE_QMD, { mode: 0o755 });
    writeFileSync(join(sandbox.pkg, "dist/index.js"), FAKE_SDK);
    symlinkSync(join(sandbox.pkg, "bin/qmd"), join(sandbox.bin, "qmd"));
    mkdirSync(sandbox.repo, { recursive: true });
    sandbox.git("init", "-q", "-b", "main");
    sandbox.git("remote", "add", "origin", "https://github.com/alvis/.agents.git");
    mkdirSync(join(sandbox.repo, "docs"));
    mkdirSync(join(sandbox.repo, "src"));
    writeFileSync(join(sandbox.repo, "README.md"), "# Repo\n");
    writeFileSync(join(sandbox.repo, "docs/guide.md"), "# Guide\n");
    writeFileSync(join(sandbox.repo, "src/a.ts"), "export const a = 1;\n");
    sandbox.git("add", "-A");
    sandbox.git("commit", "-q", "-m", "init");
    sandbox.publishHead();
    return sandbox;
  }

  /** a copy of this sandbox in its own folder, removed when the calling test finishes */
  copy(): Sandbox {
    const sandbox = new Sandbox(realpathSync(mkdtempSync(join(tmpdir(), "qmd-index-"))));
    onTestFinished(() => {
      sandbox.stopEmbeds();
      sandbox.settleEmbeds();
      rmSync(sandbox.root, { recursive: true, force: true });
    });
    copyTree(this.root, readFileSync(join(this.root, ORIGIN), "utf8"), sandbox.root);
    return sandbox;
  }

  get configFile(): string {
    return join(this.home, ".config/qmd/index.yml");
  }

  get trees(): string {
    return join(this.cache, "qmd/trees");
  }

  /** the file whose creation lets a job's held first embed finish */
  get release(): string {
    return join(this.root, "embed.release");
  }

  // runs SQL against the fake index with bun, as the script itself would read it
  sql(statements: string[]): void {
    this.settleEmbeds();
    const code = `import { Database } from "bun:sqlite"; const db = new Database(process.env.INDEX_PATH); for (const s of ${JSON.stringify(statements)}) db.run(s); db.close();`;
    const result = spawnSync("bun", ["-e", code], { env: this.env, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  }

  async runAsync(command: string): Promise<Run> {
    return new Promise((done) => {
      const child = spawn(join(scriptsDir, "qmd-index"), [command], {
        cwd: this.repo,
        env: { ...this.env, FAKE_UPDATE_HOLD: "800" },
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.on("close", (code) => done({ code, out: JSON.parse(out), stderr: "" }));
    });
  }

  git(...args: string[]): string {
    const result = spawnSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", this.repo, ...args],
      { encoding: "utf8", env: { ...process.env, HOME: this.home } },
    );
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  // stands in for a fetch: origin/HEAD follows the local tip
  publishHead(): string {
    const sha = this.git("rev-parse", "HEAD");
    this.git("update-ref", "refs/remotes/origin/main", sha);
    this.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    return sha;
  }

  commitFile(path: string, body: string): string {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true });
    writeFileSync(join(this.repo, path), body);
    this.git("add", "-A");
    this.git("commit", "-q", "-m", `add ${path}`);
    return this.git("rev-parse", "HEAD");
  }

  run(command: string, extra: NodeJS.ProcessEnv = {}, cwd = this.repo, script = join(scriptsDir, "qmd-index")): Run {
    const result = spawnSync(script, command ? [command] : [], {
      cwd,
      env: { ...this.env, ...extra },
      encoding: "utf8",
    });
    let out = {} as Output;
    try {
      out = JSON.parse(result.stdout) as Output;
    } catch {
      // usage errors print no JSON
    }
    return { code: result.status, out, stderr: result.stderr };
  }

  // a copy of the script with a stub resolver, to drive resolver answers a real checkout cannot give
  stubbed(answer: Record<string, unknown>): string {
    const dir = join(this.root, `stub-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir);
    for (const file of ["qmd-index", "qmd-index.ts"]) copyFileSync(join(scriptsDir, file), join(dir, file));
    chmodSync(join(dir, "qmd-index"), 0o755);
    writeFileSync(
      join(dir, "resolve-state-workspace"),
      `#!/usr/bin/env bash\ncat <<'JSON'\n${JSON.stringify(answer)}\nJSON\n`,
      { mode: 0o755 },
    );
    return join(dir, "qmd-index");
  }

  // what a real `qmd update` does for new files
  qmdUpdate(): void {
    this.settleEmbeds();
    spawnSync("qmd", ["--index", "index", "__sync"], { env: this.env, encoding: "utf8" });
  }

  names(run: Run): string[] {
    return run.out.collections.map((c) => c.name);
  }

  calls(): Call[] {
    return readFileSync(this.log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call);
  }

  commands(name: string): Call[] {
    return this.calls().filter((call) => call.args[0] === name);
  }

  edits(): Call[] {
    return this.commands("collection").filter((c) => ["add", "remove", "include"].includes(c.args[1]));
  }

  embedsDone(): Call[] {
    return this.commands("embed-done");
  }

  seedForeign(name = "other-repo-docs", extra: Record<string, unknown> = {}): void {
    this.settleEmbeds();
    const foreign = join(this.root, `foreign-${name}`);
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, "note.md"), "x");
    const state = existsSync(this.qmdState)
      ? JSON.parse(readFileSync(this.qmdState, "utf8"))
      : { collections: {}, contexts: {}, vec: [] };
    state.collections[name] = { path: foreign, pattern: "**/*.md", ...extra };
    writeFileSync(this.qmdState, JSON.stringify(state));
    // the fake rewrites its config file when it is missing
    rmSync(join(this.home, ".config/qmd/index.yml"), { force: true });
  }

  qmdState_(): QmdState {
    return JSON.parse(readFileSync(this.qmdState, "utf8"));
  }

  setQmdState(change: (state: QmdState) => void): void {
    this.settleEmbeds();
    const state = this.qmdState_();
    change(state);
    writeFileSync(this.qmdState, JSON.stringify(state));
    // the fake rebuilds its config file from the state when it is missing
    rmSync(this.configFile, { force: true });
  }

  async waitFor(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + WAIT_MS;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("timed out waiting for the background embed");
      await new Promise((done) => setTimeout(done, 50));
    }
  }

  // a background embed job reads and rewrites the fake state, config and index.sqlite, so every helper that touches them waits for the job to exit first
  settleEmbeds(): void {
    if (!existsSync(this.trees)) return;
    const deadline = Date.now() + WAIT_MS;
    for (const name of readdirSync(this.trees).filter((entry) => entry.endsWith(".embed.pid"))) {
      const pid = Number.parseInt(readFileSync(join(this.trees, name), "utf8"), 10);
      for (;;) {
        try {
          process.kill(pid, 0);
        } catch {
          break; // finished
        }
        if (Date.now() > deadline) throw new Error("timed out waiting for the background embed");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  }

  stopEmbeds(): void {
    if (!existsSync(this.trees)) return;
    for (const name of readdirSync(this.trees).filter((entry) => entry.endsWith(".embed.pid"))) {
      const pid = Number.parseInt(readFileSync(join(this.trees, name), "utf8"), 10);
      try {
        // the job is detached, so it leads its own process group: end the shell and the qmd step it is running alike
        process.kill(-pid, "SIGKILL");
      } catch {
        // already finished
      }
    }
  }

  // routes `qmd <first> <second>` through a shell body and every other call to the fake, keeping <pkg>/bin/qmd as the resolved package
  interceptQmd(first: string, second: string, body: string): void {
    // a running embed job resolves qmd through this link, so swap it only once the job has exited
    this.settleEmbeds();
    const wrapper = join(this.pkg, "bin/intercept");
    writeFileSync(
      wrapper,
      `#!/bin/sh\nif [ "$3" = "${first}" ] && [ "$4" = "${second}" ]; then\n${body}\nfi\nexec "${join(this.pkg, "bin/qmd")}" "$@"\n`,
      { mode: 0o755 },
    );
    rmSync(join(this.bin, "qmd"));
    symlinkSync(wrapper, join(this.bin, "qmd"));
  }

  lockDir(): string {
    mkdirSync(this.trees, { recursive: true });
    const lock = join(this.trees, `${PREFIX}.lock`);
    mkdirSync(lock);
    return lock;
  }
}

/** the run's shared sandbox for key, built once by build in a staging folder it records as the sandbox's origin */
function template(key: string, build: (root: string) => void): Sandbox {
  return new Sandbox(
    preparedTemplate(key, (root) => {
      build(root);
      writeFileSync(join(root, ORIGIN), root);
    }),
  );
}

/** the run's sandbox before any qmd-index run */
function freshTemplate(): Sandbox {
  return template("qmd-index-fresh", (root) => Sandbox.build(root));
}

/** the run's sandbox after one ensure: most cases start there, and an ensure is the costliest step of a case */
function ensuredTemplate(): Sandbox {
  return template("qmd-index-ensured", (root) => {
    const fresh = freshTemplate();
    copyTree(fresh.root, readFileSync(join(fresh.root, ORIGIN), "utf8"), root);
    const sandbox = new Sandbox(root);
    const run = sandbox.run("ensure");
    if (run.out.status !== "ready") throw new Error(`the ensured template is not ready: ${JSON.stringify(run.out)} ${run.stderr}`);
    sandbox.settleEmbeds();
    if (sandbox.embedsDone().length !== OWN.length) throw new Error("the ensured template's embed job did not finish");
    // the job has exited, so its pid file says nothing; dropped, no copy can wait on or kill a reused pid
    rmSync(join(sandbox.trees, `${PREFIX}.embed.pid`));
  });
}

// built while a spec file is collected: an ensure on an empty sandbox is the costliest step here, and the first test to need it would pay for it out of its own time limit
ensuredTemplate();

/** a sandbox before any qmd-index run */
export function fresh(): Sandbox {
  return freshTemplate().copy();
}

/** a sandbox after one ensure and its finished background embed */
export function ensured(): Sandbox {
  return ensuredTemplate().copy();
}

/** the pid of a process that has already exited */
export function deadPid(): number {
  return spawnSync("true").pid as number;
}

/** sets a path's access and modification times the given number of seconds into the past */
export function age(path: string, seconds: number): void {
  const past = new Date(Date.now() - seconds * 1000);
  utimesSync(path, past, past);
}
