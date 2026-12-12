#!/usr/bin/env -S bun --install=force
/**
 * renders the state dashboard of a state root, a stream directory, or one state
 * document in a single parse, validate, and render pass
 * @module
 */

import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

import {
  checkInvariants,
  describeIssue,
  isLegacyStatePath,
  kindForPath,
  loadStateGraph,
  scopeFiles,
} from "./state-codec.ts";
import { renderStateDashboard } from "./state-dashboard-renderer.ts";

import type { StateIssue } from "./state-codec.ts";

/** where a dashboard looks: the state root and the part of it the dashboard covers */
export interface DashboardTarget {
  /** absolute state root */
  readonly stateRoot: string;
  /** `""` for the state root with every live stream, `works/<id>` or `archive/<id>` for one stream, otherwise one state-root-relative document */
  readonly scope: string;
}

/** how one dashboard pass ended */
export type DashboardOutcome =
  | { readonly status: "rendered"; readonly html: string }
  | {
      readonly status: "invalid";
      readonly issues: readonly StateIssue[];
    };

/** the stream areas a directory target may sit in */
const STREAM_AREAS = new Set(["works", "archive"]);

/** entries whose presence makes a directory a state root; a legacy overview still names one, so it is listed as a legacy stream */
const STATE_ROOT_MARKERS = ["overview.mdcx", "overview.md", "works"];

/**
 * finds the state root and scope a path names
 * @param path a state root, a `works/<id>` or `archive/<id>` directory, or a state document
 * @returns the target, or undefined when the path names none of these
 */
export function resolveDashboardTarget(
  path: string,
): DashboardTarget | undefined {
  if (!existsSync(path)) return undefined;

  const absolute = realpathSync(path);

  if (!lstatSync(absolute).isDirectory()) return documentTarget(absolute);

  if (STREAM_AREAS.has(basename(dirname(absolute)))) {
    return {
      stateRoot: dirname(dirname(absolute)),
      scope: `${basename(dirname(absolute))}/${basename(absolute)}`,
    };
  }

  return isStateRoot(absolute) ? { stateRoot: absolute, scope: "" } : undefined;
}

/**
 * finds the state root relative to which a file sits at a state document
 * location, preferring an ancestor that is itself a state root so a stream
 * directory named like a state-root folder (`works/journals/…`) never roots the file
 * @param file absolute file path
 * @returns the target, or undefined when no ancestor binds the file to a kind
 */
function documentTarget(file: string): DashboardTarget | undefined {
  let nearest: DashboardTarget | undefined;

  for (
    let stateRoot = dirname(file);
    stateRoot !== dirname(stateRoot);
    stateRoot = dirname(stateRoot)
  ) {
    const scope = relative(stateRoot, file).split(sep).join("/");

    if (kindForPath(scope) || isLegacyStatePath(scope)) {
      if (isStateRoot(stateRoot)) return { stateRoot, scope };
      nearest ??= { stateRoot, scope };
    }
  }

  return nearest;
}

/**
 * tells whether a directory holds a state root's overview or streams
 * @param directory absolute directory
 * @returns true when a state-root marker is present
 */
function isStateRoot(directory: string): boolean {
  return STATE_ROOT_MARKERS.some((name) => existsSync(join(directory, name)));
}

/**
 * lists the entry documents of a target: every state document of the scope, so
 * documents nothing links to are checked too, plus each stream's root registry
 * so a stream without one is reported
 * @param target state root and scope
 * @returns state-root-relative entries
 */
function entriesOf(target: DashboardTarget): string[] {
  const { stateRoot, scope } = target;
  const streams =
    scope === ""
      ? liveStreams(stateRoot)
      : streamOfScope(scope)
        ? [scope]
        : undefined;

  if (!streams) return [scope];

  const entries = [
    ...(scope === "" ? scopeFiles(stateRoot, "").entries : []),
    ...streams.flatMap((stream) => scopeFiles(stateRoot, stream).entries),
  ];
  const roots = streams
    .map((stream) => `${stream}/state.mdcx`)
    .filter((root) => !entries.includes(root));

  return [...entries, ...roots];
}

/**
 * names the stream a scope is, when it is one
 * @param scope target scope
 * @returns the scope when it is a `works/<id>` or `archive/<id>` directory
 */
function streamOfScope(scope: string): string | undefined {
  return /^(?:works|archive)\/[^/]+$/u.test(scope) ? scope : undefined;
}

/**
 * lists the live stream directories of a state root
 * @param stateRoot absolute state root
 * @returns state-root-relative `works/<id>` directories, sorted; none when `works/` is absent
 */
function liveStreams(stateRoot: string): string[] {
  if (!lstatSync(join(stateRoot, "works"), { throwIfNoEntry: false })?.isDirectory())
    return [];

  return readdirSync(join(stateRoot, "works"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => `works/${name}`)
    .sort();
}

/**
 * loads, validates, and renders a target: the state root covers its own
 * documents and every live stream; a stream covers every document in it
 * @param target state root and scope
 * @returns the HTML, or every issue that refused the graph
 */
export function renderDashboard(target: DashboardTarget): DashboardOutcome {
  const graph = loadStateGraph(target.stateRoot, entriesOf(target));
  // a legacy file is reported once as an entry and again wherever an entry or a
  // link reaches its missing successor; list each once and read the rest on
  const legacy = unique(graph.issues.filter(isLegacy));
  const refused = unique(graph.issues.filter((issue) => !isLegacy(issue)));
  const issues = refused.length ? refused : unique(checkInvariants(graph));

  if (!issues.length)
    return {
      status: "rendered",
      html: renderStateDashboard(graph, target.scope || "State root", legacy),
    };

  return { status: "invalid", issues };
}

/**
 * tells a legacy-stream issue from a refusal
 * @param issue codec issue
 * @returns true for `legacy_stream`
 */
function isLegacy(issue: StateIssue): boolean {
  return issue.code === "legacy_stream";
}

/**
 * drops repeats of one reported refusal
 * @param issues codec issues
 * @returns the issues with each description once
 */
function unique(issues: readonly StateIssue[]): StateIssue[] {
  return [
    ...new Map(issues.map((issue) => [describeIssue(issue), issue])).values(),
  ];
}

const USAGE =
  "usage: render-state-dashboard.ts <state root | works/<id> or archive/<id> directory | state document> [--output <file>]\nexit 0 rendered, 1 invalid, 2 usage";

if (import.meta.main) {
  let parsed: { values: { output?: string }; positionals: string[] };

  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { output: { type: "string", short: "o" } },
    });
  } catch {
    console.error(USAGE);
    process.exit(2);
  }

  const { values, positionals } = parsed;
  const [path, ...rest] = positionals;
  const target =
    path && !rest.length ? resolveDashboardTarget(resolve(path)) : undefined;

  if (!target) {
    console.error(USAGE);
    process.exit(2);
  }

  const outcome = renderDashboard(target);

  if (outcome.status !== "rendered") {
    console.error(JSON.stringify(outcome, null, 2));
    process.exit(1);
  }

  const output =
    values.output ??
    join(mkdtempSync(join(tmpdir(), "state-dashboard-")), "index.html");

  writeFileSync(output, outcome.html);
  console.log(JSON.stringify({ status: "rendered", output }));
}
