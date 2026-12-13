/**
 * the semantic half of `state_find`: asks qmd for the state collections and
 * turns each hit back into a state-root file and a line. The runner is a
 * parameter so tests never need a live qmd; `local-retrieval.md` owns how
 * qmd is queried.
 */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** a qmd hit as the engine uses it: where the matching line is */
export interface QmdHit {
  /** absolute path of the indexed file */
  readonly file: string;
  /** one-based line of the best match in the file */
  readonly line?: number;
}

/** what a qmd query answered */
export type QmdOutcome =
  | { readonly status: "ok"; readonly hits: readonly QmdHit[] }
  | { readonly status: "unavailable"; readonly reason: string };

/** what to ask qmd */
export interface QmdRequest {
  /** the words to find by meaning */
  readonly terms: readonly string[];
  /** most hits wanted */
  readonly limit: number;
}

/** asks qmd for hits in the state collections */
export type QmdRunner = (request: QmdRequest) => QmdOutcome;

/** where the default runner finds its commands */
export interface QmdRunnerOptions {
  /** repository to ask about, since `qmd-index` names collections after the working repository; default the process directory */
  readonly cwd?: string;
  /** the `qmd-index` executable; default the one beside these scripts */
  readonly qmdIndex?: string;
  /** the `qmd` executable; default the one on `PATH` */
  readonly qmd?: string;
}

/** collection suffixes that index state-root files, as `qmd-index` names them */
const STATE_COLLECTION = /-(?:streams|history|memory)$/;

/** longest a qmd call may run: the retrieval guide measures about 2 s with reranking, so 30 s only cuts a stuck process */
const QMD_TIMEOUT_MS = 30_000;

/** what `qmd-index ensure` reports about one collection */
interface Collection {
  readonly name: string;
  readonly root: string;
}

/** the part of an `ensure` report the runner reads */
interface EnsureReport {
  readonly status: string;
  readonly mode?: string | null;
  readonly reason?: string;
  readonly collections?: readonly Collection[];
}

/** a qmd JSON hit */
interface QmdJsonHit {
  readonly file: string;
  readonly line?: number;
}

/**
 * builds the runner that queries the repository's state collections through `qmd-index` and `qmd`
 * @param options where the commands are
 * @returns a runner that answers `unavailable` in words instead of failing
 */
export function defaultQmdRunner(options: QmdRunnerOptions = {}): QmdRunner {
  const cwd = options.cwd ?? process.cwd();
  const qmdIndex = options.qmdIndex ?? join(dirname(fileURLToPath(import.meta.url)), "..", "qmd-index");
  const qmd = options.qmd ?? "qmd";

  return ({ terms, limit }) => {
    const ensured = run(qmdIndex, ["ensure"], cwd);

    if (typeof ensured === "string") return { status: "unavailable", reason: ensured };

    const report = ensured as EnsureReport;
    const collections = (report.collections ?? []).filter(({ name }) => STATE_COLLECTION.test(name));

    if (report.status !== "ready") return { status: "unavailable", reason: report.reason ?? "qmd-index is not ready" };

    if (collections.length === 0) return { status: "unavailable", reason: "qmd has no state collections" };

    // a quote inside a term would close its phrase early and make qmd refuse the whole query, so it is read as a space
    const lex = terms.map((term) => `"${term.replaceAll('"', " ")}"`).join(" ");
    const query =
      report.mode === "lexical"
        ? ["search", terms.join(" ")]
        : ["query", [`lex: ${lex}`, `vec: ${terms.join(" ")}`].join("\n"), "--no-rerank"];
    const answered = run(
      qmd,
      ["--index", "index", ...query, ...collections.flatMap(({ name }) => ["-c", name]), "-n", String(limit), "--json"],
      cwd,
    );

    if (typeof answered === "string") return { status: "unavailable", reason: answered };

    const roots = new Map(collections.map(({ name, root }) => [name, root]));

    return { status: "ok", hits: (answered as readonly QmdJsonHit[]).flatMap((hit) => locate(hit, roots)) };
  };
}

/**
 * runs one command and reads its JSON
 * @param command the executable
 * @param args its arguments
 * @param cwd where to run it
 * @returns the parsed output, or the reason it could not be had
 */
function run(command: string, args: readonly string[], cwd: string): unknown {
  const result = spawnSync(command, [...args], { cwd, encoding: "utf8", timeout: QMD_TIMEOUT_MS });

  if (result.error !== undefined) return `${command} could not run: ${result.error.message}`;

  if (result.status !== 0) return `${command} exited ${result.status}: ${result.stderr.trim().split("\n")[0]}`;

  try {
    return JSON.parse(result.stdout);
  } catch {
    // qmd prints a sentence, not JSON, when nothing matches
    return /no results/i.test(result.stdout) ? [] : `${command} printed no JSON`;
  }
}

/**
 * turns a qmd address into the file it indexes
 * @param hit a qmd JSON hit, whose `file` reads `qmd://<collection>/<path>`, with `?index=<name>` appended under a named index
 * @param roots the root directory of each state collection
 * @returns the hit with an absolute path, or nothing when the collection is not a state collection or the address is unreadable
 */
function locate(hit: QmdJsonHit, roots: ReadonlyMap<string, string>): readonly QmdHit[] {
  const [, collection = "", path = ""] = /^qmd:\/\/([^/]+)\/(.+?)(?:\?index=[^/]*)?$/.exec(hit.file) ?? [];
  const root = roots.get(collection);

  if (root === undefined) return [];

  return [{ file: join(root, path), ...(hit.line === undefined ? {} : { line: hit.line }) }];
}
