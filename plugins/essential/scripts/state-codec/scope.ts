import { lstatSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";

import {
  isFilesystemMetadata,
  isLegacyStatePath,
  kindForPath,
} from "./document.ts";

/** the files of one scope the codec reads, and the files no state kind owns */
export interface ScopeFiles {
  /** state-root-relative state documents and legacy Markdown state documents, sorted */
  readonly entries: readonly string[];
  /** state-root-relative files that are neither state documents nor native artifacts, sorted */
  readonly unrecognized: readonly string[];
}

/** stream-relative folders and files that hold native artifacts, never state documents */
const STREAM_NATIVE = {
  folders: new Set(["artifacts", "spec", "state/checkpoints"]),
  files: new Set(["lease.json"]),
};

/** state-root folders that hold streams or per-agent memory beside its index */
const GLOBAL_SKIPPED = new Set(["works", "archive"]);

/**
 * enumerates every state document of a scope, so a check sees documents nothing links to
 * @param stateRoot absolute state root
 * @param scope `works/<id>` or `archive/<id>` for one stream, or `""` for the state-root documents outside every stream
 * @returns the scope's entries and its unrecognized files, never filesystem metadata; symlinks are entries so the graph refuses them
 */
export function scopeFiles(stateRoot: string, scope: string): ScopeFiles {
  const entries: string[] = [];
  const unrecognized: string[] = [];
  const global = scope === "";

  const walk = (relativeDirectory: string): void => {
    const absolute = join(stateRoot, relativeDirectory);

    if (!lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory()) return;

    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (isFilesystemMetadata(entry.name)) continue;

      const path = posix.join(relativeDirectory, entry.name);
      const local = global ? path : posix.relative(scope, path);

      if (entry.isDirectory()) {
        const skipped = global
          ? GLOBAL_SKIPPED.has(local)
          : STREAM_NATIVE.folders.has(local);

        if (!skipped) walk(path);
      } else if (kindForPath(path) || isLegacyStatePath(path)) {
        entries.push(path);
      } else if (!(!global && STREAM_NATIVE.files.has(local))) {
        unrecognized.push(path);
      }
    }
  };

  walk(scope);

  return { entries: entries.sort(), unrecognized: unrecognized.sort() };
}

/**
 * the one definition of "legacy state is present": a Markdown file at a location whose `.mdcx` successor is a state document, whether or not that successor exists
 * @param stateRoot absolute state root
 * @param scope as {@link scopeFiles} takes it
 * @returns state-root-relative legacy paths, sorted
 */
export function legacyStatePaths(stateRoot: string, scope: string): string[] {
  return scopeFiles(stateRoot, scope).entries.filter(isLegacyStatePath);
}

/**
 * tells whether a location sits in a legacy stream: one whose directory holds `state.md` and no `state.mdcx`. A legacy root document (`overview.md`, `actors.md`, `backlogs.md`, a `MEMORY.md`) never stands in for its `.mdcx` counterpart, so only a stream is ever legacy as a whole
 * @param stateRoot absolute state root
 * @param path state-root-relative location inside a stream
 * @returns the stream's legacy `state.md` path, or undefined when `path` is outside a stream or its stream has a `state.mdcx` or no `state.md`
 */
export function legacyPredecessor(
  stateRoot: string,
  path: string,
): string | undefined {
  const stream = /^(?:works|archive)\/[^/]+(?=\/)/.exec(path)?.[0];

  if (!stream) return undefined;

  const present = (name: string): boolean =>
    lstatSync(join(stateRoot, stream, name), { throwIfNoEntry: false }) !==
    undefined;

  return present("state.md") && !present("state.mdcx")
    ? `${stream}/state.md`
    : undefined;
}
