#!/usr/bin/env bun
/**
 * watches one GitHub pull request and prints one line per real event, so a
 * harness monitor (Claude Code's Monitor tool) wakes the agent once per event
 * and a foreground run returns on the first one. ported from the `pr-wait`
 * script of tstack's babysit-pr skill (https://github.com/t3dotgg/tstack,
 * MIT License, Copyright (c) 2026 Theo Browne); this port reads over REST and
 * the review-thread route gh/threads.ts selects, so it also runs where
 * GraphQL is blocked.
 *
 * usage: pr-wait.ts <number|url> [--repo [HOST/]OWNER/REPO] [--until any-change|green|ready] [--interval <seconds>]
 *
 * --until
 *   any-change  exit after the first poll that prints an event (default)
 *   green       required checks passed on the current head (every CI check
 *               when the base branch requires none)
 *   ready       green, Greptile or Macroscope reviewed the current head, and no
 *               review thread is unresolved
 *
 * exit codes
 *   0  the --until condition is met, or the PR merged
 *   1  the condition cannot be met without action: a required check failed,
 *      the branch conflicts, the PR closed, `ready` is blocked by unresolved
 *      threads or a BEHIND branch, or GitHub stayed unreachable
 *   2  bad arguments, unknown PR, or another pr-wait already watches this PR
 *
 * stdout carries only events and fatal reasons; progress goes to stderr. state
 * lives under `pr-wait` in the temporary directory: a listening socket stops a
 * second watcher for the same PR and vanishes with its process, and a state
 * file lets a restarted watcher report what arrived while none ran. comments
 * and reviews from the PR author and the gh user are events too, so the
 * agent's own writes each wake it once. a self-authored conversation review
 * is one comment edited in place, so each new review it carries is an event,
 * while a CI update of the same review is not. review threads, which GitHub serves only through GraphQL or the
 * cloud proxy, are read only under `--until ready`, so the other modes keep
 * running when the GraphQL budget is spent. the first run for a PR
 * records what already exists and reports only what comes after.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs, value } from "../../../scripts/gh/args.ts";
import { checkFromRun, checkFromStatus } from "../../../scripts/gh/checks.ts";
import { detectRoute } from "../../../scripts/gh/detect.ts";
import { api, parseRepositorySpec, resolveRepository, WrapperError } from "../../../scripts/gh/route.ts";
import { listReviewThreads } from "../../../scripts/gh/threads.ts";
import { CONVERSATION_REVIEW_MARKER } from "./review-publication.ts";

import type { CheckEntry, CheckRun, CommitStatus } from "../../../scripts/gh/checks.ts";
import type { Route } from "../../../scripts/gh/detect.ts";
import type { ApiOptions, Repository } from "../../../scripts/gh/route.ts";
import type { GhJson, ReviewThread } from "../../../scripts/gh/threads.ts";

/** when the watcher stops on its own */
export type Until = "any-change" | "green" | "ready";

/** who wrote a comment or review */
export interface Author {
  readonly login: string;
  readonly bot: boolean;
}

/** one top-level PR comment */
export interface Comment {
  readonly id: number;
  readonly author: Author;
  readonly body: string;
  readonly url: string;
}

/** one submitted review */
export interface Review extends Comment {
  readonly state: string;
  readonly commit: string | null;
}

/** one inline review comment */
export interface InlineComment extends Comment {
  readonly replyTo: number | null;
  readonly path: string;
  readonly line: number | null;
}

/** one review thread, keyed by its comment IDs */
export interface Thread {
  readonly commentIds: readonly number[];
  readonly resolved: boolean;
}

/** everything one poll reads about the PR */
export interface Snapshot {
  readonly url: string;
  readonly state: "open" | "closed" | "merged";
  readonly head: string;
  readonly base: string;
  readonly baseOid: string | null;
  readonly body: string;
  /** GitHub's merge state, upper-cased, such as `BEHIND`, `DIRTY`, or `UNKNOWN` */
  readonly mergeState: string;
  /** one entry per check name, holding its worst bucket */
  readonly checks: ReadonlyMap<string, CheckEntry>;
  readonly comments: readonly Comment[];
  readonly reviews: readonly Review[];
  readonly inline: readonly InlineComment[];
  /** null when this mode does not read threads */
  readonly threads: readonly Thread[] | null;
}

/** what a watcher remembers across restarts */
export interface Memory {
  readonly reported: string[];
  readonly summaries: Record<string, string>;
  readonly baseOid: string | null;
  readonly mergeState: string | null;
  readonly bodyDigest: string | null;
}

/** reads GitHub for the comparisons a poll needs beyond its snapshot */
export interface Probe {
  /** files this PR touches that the base commits between the two OIDs also touch */
  overlap(head: string, oldBase: string, newBase: string): Promise<string[]>;
  /** a `; N commits behind <base>` suffix, or an empty string when unknown */
  behind(base: string, baseOid: string | null, head: string): Promise<string>;
}

/** the result of one poll */
export interface Outcome {
  readonly lines: string[];
  /** the exit code, or null to keep watching */
  readonly exit: number | null;
}

/** configuration for one evaluator */
export interface EvaluatorParams {
  readonly pr: number;
  readonly until: Until;
  readonly required: ReadonlySet<string>;
  /** the memory restored from disk, or null for a first run that records a baseline */
  readonly memory: Memory | null;
  readonly probe: Probe;
}

type Bucket = CheckEntry["bucket"];

const GATING_BOTS = ["greptile", "macroscope"];
const ADVISORY_BOTS = ["coderabbit"];
const REVIEW_BOTS = [...GATING_BOTS, ...ADVISORY_BOTS];
/** CI and deploy bots report through checks, so their PR comments are status reports */
const STATUS_BOTS = ["github-actions", "vercel", "netlify", "railway", "cloudflare"];
const FAILED: ReadonlySet<Bucket> = new Set(["fail", "cancel"]);
/** worst first, so a job that runs for both push and pull_request keeps its worse result */
const RANK: Readonly<Record<Bucket, number>> = { fail: 4, cancel: 3, pending: 2, pass: 1, skipping: 0 };
/** a state file this old describes an earlier session; replaying hours of comments as new events would bury the current ones */
const STALE_STATE_MS = 6 * 3600 * 1000;
/** ten consecutive failed polls, five minutes at the default interval, separates an outage from a blip */
const MAX_FAILED_POLLS = 10;
/** a poll makes about eight REST calls, so thirty seconds keeps one watcher under a fifth of GitHub's 5,000-call hourly REST budget */
const DEFAULT_INTERVAL_SECONDS = 30;
/** ten seconds is the fastest one watcher polls while staying under three fifths of the hourly REST budget */
const MIN_INTERVAL_SECONDS = 10;
/** five paths keep a base-move event on one readable line; the rest are counted */
const LISTED_FILES = 5;
/** a live holder answers its socket at once; two seconds of silence means it is wedged */
const HOLDER_REPLY_MS = 2000;
/** a hundred characters carry a comment's point while the event and its link still fit one line */
const SNIPPET_CHARS = 100;
/** a bot's verdict is one sentence; eighty characters keep it from crowding the rest of the summary line */
const VERDICT_CHARS = 80;
/** twelve hex characters (48 bits) make two different bodies of one PR colliding negligible */
const DIGEST_HEX_CHARS = 12;
const TRANSIENT =
  /HTTP (5\d\d|429)|rate limit|timed? ?out|connection (reset|refused)|EOF|temporar|could not resolve host|TLS handshake|Something went wrong/iu;

/** evaluates snapshots into events and an exit decision, remembering what it already reported */
export class Evaluator {
  readonly #pr: number;
  readonly #until: Until;
  readonly #required: ReadonlySet<string>;
  readonly #probe: Probe;
  readonly #reported: Set<string>;
  readonly #summaries: Record<string, string>;
  readonly #printed = new Set<string>();
  #baseline: boolean;
  #baseOid: string | null;
  #mergeState: string | null;
  #bodyDigest: string | null;
  #previousChecks: string | null = null;

  /**
   * @param params - the PR, stop condition, required checks, restored memory, and probe
   */
  constructor(params: EvaluatorParams) {
    const { pr, until, required, memory, probe } = params;
    this.#pr = pr;
    this.#until = until;
    this.#required = required;
    this.#probe = probe;
    this.#baseline = memory === null;
    this.#reported = new Set(memory?.reported);
    this.#summaries = { ...memory?.summaries };
    this.#baseOid = memory?.baseOid ?? null;
    this.#mergeState = memory?.mergeState ?? null;
    this.#bodyDigest = memory?.bodyDigest ?? null;
  }

  /**
   * the memory to persist after a poll
   * @returns a serializable copy
   */
  memory(): Memory {
    return {
      reported: [...this.#reported].sort(),
      summaries: { ...this.#summaries },
      baseOid: this.#baseOid,
      mergeState: this.#mergeState,
      bodyDigest: this.#bodyDigest,
    };
  }

  /**
   * evaluates one snapshot
   * @param snapshot - the PR as GitHub reports it now
   * @returns the event lines to print and whether to exit
   */
  async poll(snapshot: Snapshot): Promise<Outcome> {
    const poll = new Poll(this, snapshot);
    if (snapshot.state === "merged") return poll.finish(0, [`merged: ${snapshot.url}`]);
    if (snapshot.state === "closed") return poll.finish(1, [`closed without merging: ${snapshot.url}`]);
    const gate = this.#gate(poll);
    const unresolved = discussionEvents(poll);
    const reviewed = botEvents(poll, this.#summaries);
    await this.#baseEvents(poll);
    const summary = summaryLine(poll, gate, unresolved, this.#required);
    // keyed by the results too, so a rerun that finishes differently on the same head reports again
    const results = [...snapshot.checks].map(([name, entry]) => `${name}=${entry.bucket}`).sort();
    const checksKey = `checks:${snapshot.head}:${digest(results.join("\n"))}`;
    const stop = await this.#decide({ poll, gate, unresolved, reviewed, summary, checksKey });
    if (stop) return stop;
    if (gate.allDone && (gate.stable || this.#baseline))
      poll.emit(checksKey, `checks finished on ${poll.short}: ${summary}`);
    if (this.#until === "any-change" && poll.events > 0) return poll.finish(0);
    this.#baseline = false;
    return { lines: poll.lines, exit: null };
  }

  /**
   * records an event once per PR across restarts
   * @param key - the event's identity
   * @returns true when the event is new and outside the baseline, so it prints
   */
  record(key: string): boolean {
    if (this.#reported.has(key)) return false;
    this.#reported.add(key);
    return !this.#baseline;
  }

  /**
   * marks a key reported without printing it
   * @param key - the event's identity
   */
  mark(key: string): void {
    this.#reported.add(key);
  }

  /**
   * whether a key was already reported
   * @param key - the event's identity
   * @returns true when reported
   */
  has(key: string): boolean {
    return this.#reported.has(key);
  }

  /**
   * prints a line at most once per process
   * @param line - the event text, without the PR prefix
   * @returns the prefixed line, or null when it was already printed
   */
  format(line: string): string | null {
    if (this.#printed.has(line)) return null;
    this.#printed.add(line);
    return `#${this.#pr} ${line}`;
  }

  #gate(poll: Poll): GateState {
    const { checks, head } = poll.snapshot;
    // with no required checks configured, every CI check gates except the review bots' own
    const gate = this.#required.size > 0 ? [...this.#required] : [...checks.keys()].filter((name) => !botName(name));
    const label = this.#required.size > 0 ? "required check" : "check";
    const bucket = (name: string): Bucket => checks.get(name)?.bucket ?? "pending";
    const failLines = gate
      .sort()
      .filter((name) => FAILED.has(bucket(name)))
      .map((name) => {
        const link = checks.get(name)?.link ?? "";
        const line = `${label} failed: ${name} ${link}`.trimEnd();
        poll.emit(`fail:${head}:${name}:${link}`, line);
        return line;
      });
    const watched = [...checks.values()].filter((check) => !ADVISORY_BOTS.includes(botName(check.name) ?? ""));
    const gateDone = gate.length > 0 && gate.every((name) => bucket(name) !== "pending");
    const allDone = gateDone && watched.every((check) => check.bucket !== "pending");
    // checks appear a few seconds after a push; two identical polls guard against a half-registered set
    const current = JSON.stringify(watched.map((check) => [check.name, check.bucket]).sort());
    const stable = current === this.#previousChecks;
    this.#previousChecks = current;
    return {
      bucket,
      failLines,
      watched,
      allDone,
      stable,
      green: gateDone && stable && failLines.length === 0,
    };
  }

  async #baseEvents(poll: Poll): Promise<void> {
    const { base, baseOid, head, body, mergeState } = poll.snapshot;
    if (baseOid && this.#baseOid && baseOid !== this.#baseOid && !this.#baseline) {
      const touched = await this.#probe.overlap(head, this.#baseOid, baseOid);
      if (touched.length > 0) {
        const more = touched.length > LISTED_FILES ? ` and ${touched.length - LISTED_FILES} more` : "";
        poll.emit(
          `base:${baseOid}`,
          `${base} moved to ${baseOid.slice(0, 7)} and touches files in this PR: ${touched.slice(0, LISTED_FILES).join(", ")}${more}`,
        );
      }
    }
    if (baseOid) this.#baseOid = baseOid;
    if (mergeState !== "UNKNOWN") {
      if ((mergeState === "BEHIND" || mergeState === "DIRTY") && this.#mergeState !== mergeState)
        poll.emit(`merge:${mergeState}:${head}:${baseOid}`, mergeLine(mergeState, base));
      this.#mergeState = mergeState;
    }
    const bodyDigest = digest(body);
    if (this.#bodyDigest !== null && this.#bodyDigest !== bodyDigest)
      poll.emit(`body:${bodyDigest}`, `description edited: ${poll.snapshot.url}`);
    this.#bodyDigest = bodyDigest;
  }

  async #decide(decision: Decision): Promise<Outcome | null> {
    const { poll, gate, unresolved, reviewed, summary, checksKey } = decision;
    const { base, baseOid, head, mergeState } = poll.snapshot;
    if (this.#until === "any-change") return null;
    if (mergeState === "DIRTY") return poll.finish(1, [mergeLine("DIRTY", base)]);
    if (gate.failLines.length > 0) return poll.finish(1, gate.failLines);
    if (!gate.green) return null;
    if (this.#until === "green") {
      this.mark(checksKey);
      return poll.finish(0, [`green on ${poll.short}: ${summary}${await this.#probe.behind(base, baseOid, head)}`]);
    }
    // ready waits for Greptile or Macroscope, never for CodeRabbit
    if (reviewed.length === 0) return null;
    if (unresolved !== null && unresolved.length > 0)
      return poll.finish(1, [`blocked by ${unresolved.length} unresolved threads on ${poll.short}: ${unresolved.join(" ")}`]);
    if (mergeState === "BEHIND") return poll.finish(1, [mergeLine("BEHIND", base)]);
    this.mark(checksKey);
    return poll.finish(0, [`ready on ${poll.short}: ${summary}${await this.#probe.behind(base, baseOid, head)}`]);
  }
}

/** the check gate one poll computed */
interface GateState {
  bucket(name: string): Bucket;
  readonly failLines: readonly string[];
  readonly watched: readonly CheckEntry[];
  readonly allDone: boolean;
  readonly stable: boolean;
  readonly green: boolean;
}

/** the inputs of one exit decision */
interface Decision {
  readonly poll: Poll;
  readonly gate: GateState;
  readonly unresolved: readonly string[] | null;
  readonly reviewed: readonly string[];
  readonly summary: string;
  readonly checksKey: string;
}

/** one poll's printed lines and event count */
class Poll {
  readonly snapshot: Snapshot;
  readonly short: string;
  readonly lines: string[] = [];
  readonly botStatus = new Map<string, string>();
  events = 0;
  readonly #evaluator: Evaluator;

  /**
   * @param evaluator - remembers reported events
   * @param snapshot - the PR as GitHub reports it now
   */
  constructor(evaluator: Evaluator, snapshot: Snapshot) {
    this.#evaluator = evaluator;
    this.snapshot = snapshot;
    this.short = snapshot.head.slice(0, 7);
  }

  /**
   * prints an event once per PR across restarts
   * @param key - the event's identity
   * @param line - the event text
   */
  emit(key: string, line: string): void {
    if (!this.#evaluator.record(key)) return;
    this.events += 1;
    this.say(line);
  }

  /**
   * prints a line once per process
   * @param line - the text
   */
  say(line: string): void {
    const formatted = this.#evaluator.format(line);
    if (formatted !== null) this.lines.push(formatted);
  }

  /**
   * ends the watch
   * @param code - the exit code
   * @param closing - lines printed before exiting
   * @returns the outcome
   */
  finish(code: number, closing: readonly string[] = []): Outcome {
    for (const line of closing) this.say(line);
    return { lines: this.lines, exit: code };
  }

  /**
   * whether an event key was already reported
   * @param key - the event's identity
   * @returns true when reported
   */
  reported(key: string): boolean {
    return this.#evaluator.has(key);
  }
}

/**
 * reports human comments, reviews, and inline threads, the PR author's and the gh user's included, since an agent often publishes as the maintainer it works for; its own writes therefore wake it once each. edits are never events, except a new review republished into a self-authored conversation review
 * @param poll - the current poll
 * @returns links to the first comment of every unresolved thread, or null when threads were not read
 */
function discussionEvents(poll: Poll): string[] | null {
  const { comments, reviews, inline, threads } = poll.snapshot;
  for (const comment of comments) {
    const { login, bot } = comment.author;
    if (botName(login) || (bot && STATUS_BOTS.some((name) => login.includes(name)))) continue;
    const marker = CONVERSATION_REVIEW_MARKER.exec(comment.body)?.[0].trim();
    // a self-authored review lives in one comment edited in place, so each review its marker names is an event of its own
    if (marker === undefined) poll.emit(`c:${comment.id}`, `comment from ${login}: ${snippet(comment.body)} ${comment.url}`);
    else poll.emit(`c:${comment.id}:${marker}`, `review from ${login} (conversation): ${snippet(comment.body)} ${comment.url}`);
  }
  for (const review of reviews) {
    const { login, bot } = review.author;
    if (bot) continue;
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state) || review.body.trim() !== "") {
      const state = review.state.toLowerCase().replaceAll("_", " ");
      // keyed by state too, so dismissing a reported review reports again
      poll.emit(`r:${review.id}:${review.state}`, `review from ${login} (${state}): ${snippet(review.body)} ${review.url}`);
    }
  }
  for (const comment of inline) {
    const kind = comment.replyTo === null ? "new thread" : "thread reply";
    const where = comment.line === null ? comment.path : `${comment.path}:${comment.line}`;
    poll.emit(`t:${comment.id}`, `${kind} from ${comment.author.login} on ${where}: ${snippet(comment.body)} ${comment.url}`);
  }
  if (threads === null) return null;
  const urls = new Map(inline.map((comment) => [comment.id, comment.url]));
  return threads
    .filter((thread) => !thread.resolved && thread.commentIds.length > 0)
    .map((thread) => urls.get(thread.commentIds[0]!) ?? `comment ${thread.commentIds[0]}`);
}

/**
 * reports each review bot finishing on the head; a bot with checks is done when they finish, otherwise once it reviews the head or its summary names it
 * @param poll - the current poll
 * @param summaries - each gating bot summary's last digest, updated in place
 * @returns the gating bots that reviewed the head
 */
function botEvents(poll: Poll, summaries: Record<string, string>): string[] {
  const { checks, comments, reviews, head } = poll.snapshot;
  const reviewed: string[] = [];
  for (const bot of REVIEW_BOTS) {
    const advisory = ADVISORY_BOTS.includes(bot);
    const own = [...checks.values()].filter((check) => botName(check.name) === bot);
    const notes = comments.filter((comment) => botName(comment.author.login) === bot);
    const onHead = reviews.some((review) => botName(review.author.login) === bot && review.commit === head);
    const done = own.length > 0 ? own.every((check) => check.bucket !== "pending") : onHead || notes.some((note) => note.body.includes(poll.short));
    if (advisory && own.length > 0) poll.botStatus.set(bot, `${bot} ${own[0]!.state.toLowerCase() || own[0]!.bucket} (advisory)`);
    else if (own.length > 0 || notes.length > 0 || onHead)
      poll.botStatus.set(bot, `${bot} ${done ? "done" : "pending"}${advisory ? " (advisory)" : ""}`);
    const key = `bot:${bot}:${head}`;
    const wasDone = poll.reported(key);
    if (done) {
      if (!advisory) reviewed.push(bot);
      const failed = own.filter((check) => FAILED.has(check.bucket)).map((check) => check.name);
      const detail = [notes.map((note) => verdict(note.body)).find(Boolean) ?? "", failed.length > 0 ? `failed: ${failed.join(", ")}` : ""]
        .filter(Boolean)
        .join("; ");
      poll.emit(key, `${bot} finished on ${poll.short}${detail ? `: ${detail}` : ""}${advisory ? " (advisory, not waited on)" : ""}`);
    }
    if (advisory) continue;
    for (const note of notes) {
      const next = digest(note.body);
      const previous = summaries[note.id];
      summaries[note.id] = next;
      if (wasDone && previous && previous !== next)
        poll.emit(`summary:${note.id}:${next}`, `${bot} summary changed on ${poll.short}: ${verdict(note.body) || snippet(note.body)} ${note.url}`);
    }
  }
  return reviewed;
}

/**
 * summarizes the head's checks, review bots, threads, and merge state on one line
 * @param poll - the current poll
 * @param gate - the computed check gate
 * @param unresolved - unresolved thread links, or null when threads were not read
 * @param required - the base branch's required checks
 * @returns the summary
 */
function summaryLine(poll: Poll, gate: GateState, unresolved: readonly string[] | null, required: ReadonlySet<string>): string {
  const counts = new Map<Bucket, number>();
  for (const check of gate.watched) counts.set(check.bucket, (counts.get(check.bucket) ?? 0) + 1);
  const failed = gate.watched.filter((check) => FAILED.has(check.bucket)).map((check) => check.name).sort();
  const green = [...required].filter((name) => ["pass", "skipping"].includes(gate.bucket(name))).length;
  return [
    [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([bucket, count]) => `${count} ${bucket}`).join(", ") +
      (failed.length > 0 ? ` (${failed.join(", ")})` : ""),
    required.size > 0 ? `required ${green}/${required.size} green` : "",
    REVIEW_BOTS.flatMap((bot) => poll.botStatus.get(bot) ?? []).join(", ") || "no Greptile or Macroscope yet",
    unresolved === null ? "" : `${unresolved.length} unresolved threads`,
    `merge state ${poll.snapshot.mergeState}`,
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * the review bot a login or check name belongs to
 * @param text - a login or check name
 * @returns the bot, or undefined
 */
function botName(text: string): string | undefined {
  const lowered = text.toLowerCase();
  return REVIEW_BOTS.find((bot) => lowered.includes(bot));
}

/**
 * the line reporting a BEHIND or DIRTY merge state
 * @param mergeState - `BEHIND` or `DIRTY`
 * @param base - the base branch
 * @returns the line
 */
function mergeLine(mergeState: string, base: string): string {
  return mergeState === "DIRTY"
    ? `merge state is DIRTY: the branch conflicts with ${base}, rebase it`
    : `merge state is BEHIND: update the branch from ${base} before merging`;
}

/**
 * strips HTML comments and tags
 * @param body - Markdown or HTML text
 * @returns plain text
 */
function plain(body: string): string {
  const text = body.replace(/<!--[\s\S]*?-->/gu, " ").replace(/<[^>]+>/gu, " ");
  return text.replace(/&(amp|lt|gt|quot|#39);/gu, (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[entity] ?? entity);
}

/**
 * one-line excerpt
 * @param body - the text
 * @param limit - maximum characters
 * @returns the excerpt
 */
function snippet(body: string, limit = SNIPPET_CHARS): string {
  const text = plain(body).replace(/\s+/gu, " ").trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 3)}...`;
}

/**
 * the verdict or confidence line of a bot summary
 * @param body - the summary
 * @returns the line, or an empty string
 */
function verdict(body: string): string {
  const line = plain(body)
    .split("\n")
    .find((candidate) => /verdict|confidence score/iu.test(candidate));
  return line === undefined ? "" : snippet(line.replaceAll("*", ""), VERDICT_CHARS);
}

/**
 * a short whitespace-insensitive content hash
 * @param body - the text
 * @returns the hash's first DIGEST_HEX_CHARS hex characters
 */
function digest(body: string): string {
  return createHash("sha1").update(plain(body).replace(/\s+/gu, " ")).digest("hex").slice(0, DIGEST_HEX_CHARS);
}


/**
 * runs the watcher until its condition holds
 * @param argv - arguments after the script
 * @param env - process environment
 * @returns the exit code
 */
export async function main(argv: readonly string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  const target = await parseTarget(argv, env);
  if (typeof target === "number") return target;
  const { repository, pr, until, intervalSeconds } = target;
  // every harness sandbox lets a session write its temporary directory, so the watcher runs wherever its session does
  const stateDir = join(tmpdir(), "pr-wait");
  const stem = `${repository.host}__${repository.owner}__${repository.repo}__${pr}`;
  // a hashed socket name stays inside the 104-byte Unix socket path limit whatever the repository is called
  const lock = join(stateDir, `${createHash("sha1").update(stem).digest("hex").slice(0, 16)}.sock`);
  let holder: number | null;
  try {
    mkdirSync(stateDir, { recursive: true });
    holder = await acquireLock(lock);
  } catch (error) {
    process.stdout.write(`pr-wait: cannot take the watcher lock at ${lock}: ${(error as Error).message}\n`);
    return 2;
  }
  if (holder !== null) {
    const remedy = Number.isNaN(holder)
      ? `An unknown process holds ${lock} without answering; if no events reach you, find it with \`lsof ${lock}\`, stop it, and start again.`
      : `If no events reach you from it, run \`kill ${holder}\` and start again.`;
    process.stdout.write(
      `pr-wait: another watcher already watches ${repository.owner}/${repository.repo}#${pr}, so this one exits to avoid duplicate events. ${Number.isNaN(holder) ? "" : `Its pid is ${holder}. `}${remedy}\n`,
    );
    return 2;
  }
  const reader = new GitHubReader({ repository, pr, route: detectRoute(env), threads: until === "ready" });
  return await watch({ pr, until, reader, intervalSeconds, statePath: join(stateDir, `${stem}.json`) });
}

/** the parsed command line */
interface Target {
  readonly repository: Repository;
  readonly pr: number;
  readonly until: Until;
  readonly intervalSeconds: number;
}

/** what the poll loop needs */
interface WatchParams {
  readonly pr: number;
  readonly until: Until;
  readonly reader: GitHubReader;
  readonly intervalSeconds: number;
  readonly statePath: string;
}

/**
 * polls until the evaluator exits or GitHub stays unreachable; the first poll also reads the required checks, so a transient failure there is retried like any other
 * @param params - the PR, stop condition, reader, interval, and state path
 * @returns the exit code
 */
async function watch(params: WatchParams): Promise<number> {
  const { pr, until, reader, intervalSeconds, statePath } = params;
  const memory = loadMemory(statePath);
  let evaluator: Evaluator | null = null;
  for (let failures = 0; ; ) {
    try {
      const snapshot = await reader.snapshot();
      if (evaluator === null) {
        const required = await reader.required(snapshot.base);
        log(`watching #${pr} until ${until}; required checks: ${[...required].sort().join(", ") || "none set, so every CI check gates"}`);
        evaluator = new Evaluator({ pr, until, required, memory, probe: reader });
      }
      const outcome = await evaluator.poll(snapshot);
      failures = 0;
      for (const line of outcome.lines) process.stdout.write(`${line}\n`);
      saveMemory(statePath, evaluator.memory());
      if (outcome.exit !== null) return outcome.exit;
    } catch (error) {
      const message = (error as Error).message;
      failures += 1;
      if (!TRANSIENT.test(message) || failures >= MAX_FAILED_POLLS) {
        if (evaluator !== null) saveMemory(statePath, evaluator.memory());
        process.stdout.write(`pr-wait: stopped: ${failures > 1 ? `GitHub unreachable for ${failures} polls: ` : ""}${message}\n`);
        return 1;
      }
      log(`poll failed (${failures}/${MAX_FAILED_POLLS}): ${message}`);
    }
    await Bun.sleep(intervalSeconds * 1000);
  }
}

/**
 * parses the command line and confirms the PR exists
 * @param argv - arguments after the script
 * @param env - process environment
 * @returns the target, or exit code 2 after printing why
 */
export async function parseTarget(argv: readonly string[], env: Record<string, string | undefined>): Promise<Target | number> {
  try {
    const parsed = parseArgs(argv, { values: ["until", "interval"] });
    const selector = parsed.positionals[0]?.trim();
    if (!selector) throw new WrapperError("missing PR number. Did a variable expand to nothing? Usage: pr-wait.ts <pr> [--repo owner/name]");
    const url = /^https?:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/pull\/(\d+)(?:[/?#]\S*)?$/u.exec(selector);
    const number = /^#?(\d+)$/u.exec(selector);
    if (!url && !number) throw new WrapperError(`'${selector}' is not a PR number or PR URL`);
    const pr = Number((url ?? number)![1]);
    if (pr <= 0) throw new WrapperError(`'${selector}' is not a valid PR number`);
    const repoFlag = value(parsed, "repo");
    const repository = url && repoFlag === undefined ? parseRepositorySpec(selector) : await resolveRepository(repoFlag, env);
    const until = value(parsed, "until") ?? "any-change";
    if (until !== "any-change" && until !== "green" && until !== "ready")
      throw new WrapperError(`--until must be any-change, green, or ready, not '${until}'`);
    const intervalSeconds = Number(value(parsed, "interval") ?? DEFAULT_INTERVAL_SECONDS);
    if (!Number.isFinite(intervalSeconds)) throw new WrapperError("--interval must be a number of seconds");
    try {
      await api(repository, `repos/${repository.owner}/${repository.repo}/pulls/${pr}`);
    } catch (error) {
      // a transient failure is retried by the poll loop
      if (!TRANSIENT.test((error as Error).message))
        throw new WrapperError(`cannot read ${repository.owner}/${repository.repo}#${pr}: ${(error as Error).message}`);
    }
    return { repository, pr, until, intervalSeconds: Math.max(intervalSeconds, MIN_INTERVAL_SECONDS) };
  } catch (error) {
    if (!(error instanceof WrapperError)) throw error;
    process.stdout.write(`pr-wait: ${error.message}\n`);
    return 2;
  }
}

/**
 * takes the per-PR lock by listening on a Unix socket, which the OS releases when the holder dies, so a stale lock or a reused pid never blocks a start
 * @param path - the socket path
 * @returns null when acquired, or the live holder's pid
 */
export async function acquireLock(path: string): Promise<number | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const server = createServer((socket) => socket.end(String(process.pid)));
    const failure = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      server.once("error", resolve);
      server.listen(path, () => resolve(null));
    });
    if (failure === null) {
      // the poll loop keeps the process alive; the server must not
      server.unref();
      // two starters that both found a dead socket can each delete and relisten; only the one whose socket answers keeps it
      const answer = await askHolder(path);
      if (answer !== process.pid) {
        server.close();
        return answer ?? Number.NaN;
      }
      const owned = statSync(path).ino;
      process.on("exit", () => {
        if (statSync(path, { throwIfNoEntry: false })?.ino === owned) rmSync(path, { force: true });
      });
      for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const)
        process.on(signal, () => process.exit(code));
      return null;
    }
    if (failure.code !== "EADDRINUSE") throw failure;
    const holder = await askHolder(path);
    if (holder !== null) return holder;
    // nothing listens: the file was left by a watcher that died
    rmSync(path, { force: true });
  }
  throw new WrapperError(`cannot take the watcher lock at ${path}`, 2);
}

/**
 * asks a lock socket's listener for its pid
 * @param path - the socket path
 * @returns the holder's pid, NaN when it holds the socket without answering, or null when nothing listens
 */
async function askHolder(path: string): Promise<number | null> {
  return await new Promise((resolve) => {
    const socket = connect(path);
    let reply = "";
    socket.setTimeout(HOLDER_REPLY_MS, () => {
      socket.destroy();
      resolve(Number.NaN);
    });
    socket.on("data", (chunk) => (reply += chunk.toString()));
    socket.on("end", () => resolve(Number(reply.trim())));
    socket.on("error", () => resolve(null));
  });
}

/**
 * restores a recent state file
 * @param path - the state file
 * @returns the memory, or null to record a fresh baseline
 */
function loadMemory(path: string): Memory | null {
  try {
    if (Date.now() - statSync(path).mtimeMs > STALE_STATE_MS) return null;
    return JSON.parse(readFileSync(path, "utf8")) as Memory;
  } catch {
    return null;
  }
}

/**
 * writes the state file atomically
 * @param path - the state file
 * @param memory - what to remember
 */
function saveMemory(path: string, memory: Memory): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(memory));
  renameSync(`${path}.tmp`, path);
}

/**
 * progress for a human; stdout stays reserved for events
 * @param message - the progress line
 */
function log(message: string): void {
  process.stderr.write(`pr-wait: ${message}\n`);
}

/** one REST call relative to the PR's host */
export type ApiCall = <T>(path: string, options?: ApiOptions) => Promise<T>;

/** what a reader reads and how */
export interface ReaderParams {
  readonly repository: Repository;
  readonly pr: number;
  readonly route: Route;
  /** whether to read review threads, which only `--until ready` needs */
  readonly threads: boolean;
  /** the REST transport; defaults to `gh api` */
  readonly call?: ApiCall;
  /** the `gh` runner for review threads; defaults to a synchronous `gh` */
  readonly gh?: GhJson;
}

/** REST shapes this reader consumes */
interface RestUser {
  readonly login: string;
  readonly type?: string;
}

interface RestPull {
  readonly html_url: string;
  readonly state: string;
  readonly merged?: boolean;
  readonly body: string | null;
  readonly mergeable_state?: string;
  readonly head: { readonly sha: string };
  readonly base: { readonly ref: string };
}

interface RestComment {
  readonly id: number;
  readonly html_url: string;
  readonly body: string | null;
  readonly user: RestUser | null;
}

interface RestReview extends RestComment {
  readonly state: string;
  readonly commit_id: string | null;
}

interface RestInline extends RestComment {
  readonly in_reply_to_id?: number;
  readonly path: string;
  readonly line: number | null;
  readonly original_line?: number | null;
}

/** reads one PR from GitHub over REST and the selected review-thread route */
export class GitHubReader implements Probe {
  readonly #repository: Repository;
  readonly #pr: number;
  readonly #route: Route;
  readonly #threads: boolean;
  readonly #call: ApiCall;
  readonly #gh: GhJson;
  readonly #root: string;
  readonly #files = new Map<string, Set<string>>();

  /**
   * @param params - the PR, route, thread mode, and optional transports
   */
  constructor(params: ReaderParams) {
    const { repository, pr, route, threads, call, gh } = params;
    this.#repository = repository;
    this.#pr = pr;
    this.#route = route;
    this.#threads = threads;
    this.#call = call ?? (async <T>(path: string, options?: ApiOptions): Promise<T> => await api<T>(repository, path, options));
    this.#gh = gh ?? ghJson;
    this.#root = `repos/${repository.owner}/${repository.repo}`;
  }

  /**
   * required check names from rulesets and classic branch protection, so a required check that has not started counts as pending instead of green by omission
   * @param base - the PR's base branch
   * @returns the names
   */
  async required(base: string): Promise<Set<string>> {
    const branch = encodeBranch(base);
    const names = new Set<string>();
    try {
      const rules = await this.#call<{ type: string; parameters?: { required_status_checks?: { context: string }[] } }[] | null>(
        `${this.#root}/rules/branches/${branch}`,
      );
      for (const rule of rules ?? [])
        if (rule.type === "required_status_checks")
          for (const check of rule.parameters?.required_status_checks ?? []) names.add(check.context);
    } catch (error) {
      if (TRANSIENT.test((error as Error).message)) throw error;
      log(`could not read rulesets: ${(error as Error).message}`);
    }
    try {
      const protection = await this.#call<{ contexts?: string[]; checks?: { context: string }[] } | null>(
        `${this.#root}/branches/${branch}/protection/required_status_checks`,
      );
      for (const context of protection?.contexts ?? []) names.add(context);
      for (const check of protection?.checks ?? []) names.add(check.context);
    } catch (error) {
      const message = (error as Error).message;
      if (TRANSIENT.test(message)) throw error;
      // 404 means the branch has no classic protection, which is normal
      if (!message.includes("404")) log(`could not read branch protection: ${message}`);
    }
    return names;
  }

  /**
   * reads the PR as GitHub reports it now; a merged or closed PR needs nothing else
   * @returns the snapshot
   */
  async snapshot(): Promise<Snapshot> {
    const pull = await this.#call<RestPull>(`${this.#root}/pulls/${this.#pr}`);
    const state = pull.merged ? "merged" : pull.state === "closed" ? "closed" : "open";
    const open = state === "open";
    const [baseOid, checks, comments, reviews, inline] = open
      ? await Promise.all([
          this.#baseOid(pull.base.ref),
          this.#checks(pull.head.sha),
          this.#list<RestComment>(`${this.#root}/issues/${this.#pr}/comments`),
          this.#list<RestReview>(`${this.#root}/pulls/${this.#pr}/reviews`),
          this.#list<RestInline>(`${this.#root}/pulls/${this.#pr}/comments`),
        ])
      : [null, new Map<string, CheckEntry>(), [], [], []];
    const threads: ReviewThread[] | null =
      open && this.#threads ? listReviewThreads(this.#gh, this.#route, { ...this.#repository, number: this.#pr }) : null;
    return {
      url: pull.html_url,
      state,
      head: pull.head.sha,
      base: pull.base.ref,
      baseOid,
      body: pull.body ?? "",
      mergeState: (pull.mergeable_state ?? "unknown").toUpperCase(),
      checks,
      comments: comments.map(toComment),
      reviews: reviews.map((review) => ({ ...toComment(review), state: review.state, commit: review.commit_id })),
      inline: inline.map((comment) => ({
        ...toComment(comment),
        replyTo: comment.in_reply_to_id ?? null,
        path: comment.path,
        line: comment.line ?? comment.original_line ?? null,
      })),
      threads: threads?.map((thread) => ({ commentIds: thread.comment_ids, resolved: thread.resolved })) ?? null,
    };
  }

  /**
   * files this PR touches that the base commits between the two OIDs also touch
   * @param head - the PR head, which caches the PR's file list
   * @param oldBase - the previous base tip
   * @param newBase - the current base tip
   * @returns the shared paths, sorted
   */
  async overlap(head: string, oldBase: string, newBase: string): Promise<string[]> {
    try {
      if (!this.#files.has(head)) {
        const files = await this.#list<{ filename: string }>(`${this.#root}/pulls/${this.#pr}/files`);
        this.#files.set(head, new Set(files.map((file) => file.filename)));
      }
      const compare = await this.#call<{ files?: { filename: string }[] }>(`${this.#root}/compare/${oldBase}...${newBase}`);
      const mine = this.#files.get(head)!;
      return (compare.files ?? []).map((file) => file.filename).filter((name) => mine.has(name)).sort();
    } catch (error) {
      log(`could not compare base commits: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * how far the head is behind its base
   * @param base - the base branch
   * @param baseOid - the base tip
   * @param head - the PR head
   * @returns a `; N commits behind <base>` suffix, or an empty string
   */
  async behind(base: string, baseOid: string | null, head: string): Promise<string> {
    if (!baseOid) return "";
    try {
      const { behind_by: count } = await this.#call<{ behind_by: number }>(`${this.#root}/compare/${baseOid}...${head}`);
      return `; ${count} commit${count === 1 ? "" : "s"} behind ${base}`;
    } catch {
      return "";
    }
  }

  async #baseOid(base: string): Promise<string | null> {
    try {
      return (await this.#call<{ object: { sha: string } }>(`${this.#root}/git/ref/heads/${encodeBranch(base)}`)).object.sha;
    } catch (error) {
      // a deleted base branch has no tip to compare against
      if ((error as Error).message.includes("404")) return null;
      throw error;
    }
  }

  async #checks(head: string): Promise<Map<string, CheckEntry>> {
    const [runs, statuses] = await Promise.all([
      this.#call<{ check_runs: CheckRun[] }[]>(`${this.#root}/commits/${head}/check-runs?per_page=100`, { paginate: true }),
      this.#call<{ statuses: CommitStatus[] }[]>(`${this.#root}/commits/${head}/status?per_page=100`, { paginate: true }),
    ]);
    const entries = [
      ...runs.flatMap((page) => page.check_runs).map(checkFromRun),
      ...statuses.flatMap((page) => page.statuses).map(checkFromStatus),
    ];
    const checks = new Map<string, CheckEntry>();
    for (const entry of entries) {
      const current = checks.get(entry.name);
      if (current === undefined || RANK[entry.bucket] > RANK[current.bucket]) checks.set(entry.name, entry);
    }
    return checks;
  }

  async #list<T>(path: string): Promise<T[]> {
    // GitHub's REST page maximum is 100, so that size minimizes requests without limiting coverage
    const pages = await this.#call<T[][]>(`${path}?per_page=100`, { paginate: true });
    return pages.flat();
  }
}

/**
 * maps a REST comment onto the evaluator's shape
 * @param comment - the REST comment
 * @returns the comment
 */
function toComment(comment: RestComment): Comment {
  return {
    id: comment.id,
    author: { login: comment.user?.login ?? "ghost", bot: comment.user?.type === "Bot" },
    body: comment.body ?? "",
    url: comment.html_url,
  };
}

/**
 * escapes a branch name for a REST path, keeping its slashes
 * @param branch - the branch name
 * @returns the path segment
 */
function encodeBranch(branch: string): string {
  return branch.split("/").map(encodeURIComponent).join("/");
}

/**
 * runs `gh` synchronously and parses its JSON output, for the review-thread reader
 * @param arguments_ - the `gh` arguments
 * @returns the parsed stdout
 */
function ghJson(arguments_: readonly string[]): unknown {
  const completed = spawnSync("gh", arguments_, { encoding: "utf8" });
  if (completed.status !== 0) throw new WrapperError(completed.stderr.trim() || `gh exited ${completed.status}`, completed.status ?? 1);
  return JSON.parse(completed.stdout);
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
