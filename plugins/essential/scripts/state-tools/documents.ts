/**
 * finds and loads the state documents a read addresses: which kind or path,
 * in which stream, and whether the stream is legacy Markdown the tools stay out of
 */

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { parse } from "contextual-markdown@1.1.0";

import {
  isFilesystemMetadata,
  kindForPath,
  legacyStreamIssue,
} from "../state-codec/document.ts";
import { legacyPredecessor, scopeFiles } from "../state-codec/scope.ts";
import { STATE_DOCUMENTS } from "../state-model.ts";

import type { Mdcx, ParsedNamespace, ParseError } from "contextual-markdown@1.1.0";

import type { StateIssue } from "../state-codec/document.ts";
import type { DocumentKind } from "../state-model.ts";

/** a parsed state document and where it sits */
export interface LoadedDocument {
  /** state-root-relative path */
  readonly path: string;
  /** the parsed document */
  readonly document: Mdcx<ParsedNamespace>;
}

/** a state document that does not parse, as only a parse error cites a line */
export interface ParseFailure {
  /** state-root-relative path */
  readonly path: string;
  /** one-based line of the failure, when the parser gave one */
  readonly line?: number;
  /** the parser's message without its position suffix */
  readonly message: string;
}

/** which documents a read addresses, or why none can be */
export type DocumentChoice =
  | { readonly status: "found"; readonly kind: DocumentKind; readonly path: string }
  | { readonly status: "listing"; readonly kind: DocumentKind; readonly paths: readonly string[] }
  | { readonly status: "legacy_stream"; readonly issue: StateIssue }
  | { readonly status: "missing"; readonly message: string };

/** what names the documents a read addresses */
export interface DocumentRequest {
  /** a document kind, or a state-root- or stream-relative path with or without `.mdcx` */
  readonly doc: string;
  /** `works/<id>` or `archive/<id>` the request is scoped to */
  readonly scope?: string;
  /** picks one document of a kind that has several: a file name, a slug, or an agent */
  readonly slug?: string;
}

/** a state root opened for reading, caching what it parses */
export interface StateSession {
  /** absolute state root */
  readonly root: string;
  /** reads and parses one document; undefined when the file is absent */
  load(path: string): LoadedDocument | ParseFailure | undefined;
  /** reads one file's raw content; undefined when absent */
  content(path: string): string | undefined;
  /** reads one file's bytes for receipt checks; undefined when absent, "unreadable" when it exists but cannot be read */
  bytes(path: string): Uint8Array | "unreadable" | undefined;
  /** state-root-relative state documents of a scope, `""` being the root documents, as its folders stood when the session first listed it */
  documents(scope: string): readonly string[];
  /** stream ids with a live or archived directory, sorted */
  streams(): readonly string[];
}

/** a position suffix the parser appends to its message */
const POSITION_SUFFIX = / \(line (\d+), column \d+\)$/;

/**
 * opens a state root for reading
 * @param root absolute state root
 * @returns the session
 */
export function openSession(root: string): StateSession {
  const parsed = new Map<string, LoadedDocument | ParseFailure | undefined>();

  const content = (path: string): string | undefined =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;

  // one call lists its stream several times, and each listing is a request per folder on a network volume
  const listed = new Map<string, readonly string[]>();
  const documents = (scope: string): readonly string[] => {
    const entries = listed.get(scope) ?? scopeFiles(root, scope).entries;

    listed.set(scope, entries);

    return entries;
  };

  const read = new Map<string, Uint8Array | "unreadable" | undefined>();
  const bytes = (path: string): Uint8Array | "unreadable" | undefined => {
    if (!read.has(path)) read.set(path, readBytes(join(root, path)));

    return read.get(path);
  };

  return {
    root,
    content,
    bytes,
    load(path) {
      if (!parsed.has(path)) parsed.set(path, parseDocument(path, content(path)));

      return parsed.get(path);
    },
    documents,
    streams: () =>
      ["works", "archive"].flatMap((folder) =>
        existsSync(join(root, folder))
          ? readdirSync(join(root, folder), { withFileTypes: true })
              .filter((entry) => entry.isDirectory() && !isFilesystemMetadata(entry.name))
              .map((entry) => entry.name)
          : [],
      ).sort(),
  };
}

/** a document a writer staged: its bytes, and the parse it holds for them, if any */
export interface StagedSource {
  readonly source: string;
  readonly parsed?: { readonly source: string; readonly document: Mdcx<ParsedNamespace> };
}

/**
 * lays staged documents over a session, so a read sees what a write would leave without the bytes being on disk
 * @param session the state root
 * @param staged state-root-relative path → the staged document
 * @returns a session reading each staged document in place of the file, a new one included in its scope's listing
 */
export function overlaySession(session: StateSession, staged: ReadonlyMap<string, StagedSource>): StateSession {
  const parsed = new Map<string, LoadedDocument | ParseFailure>();
  const inScope = (scope: string, path: string): boolean =>
    scope === "" ? !/^(?:works|archive)\//.test(path) : path.startsWith(`${scope}/`);

  return {
    root: session.root,
    content: (path) => staged.get(path)?.source ?? session.content(path),
    bytes: (path) => {
      const draft = staged.get(path);

      return draft === undefined ? session.bytes(path) : new TextEncoder().encode(draft.source);
    },
    load(path) {
      const draft = staged.get(path);

      if (draft === undefined) return session.load(path);

      if (!parsed.has(path)) {
        parsed.set(
          path,
          draft.parsed?.source === draft.source
            ? { path, document: draft.parsed.document }
            : (parseDocument(path, draft.source) as LoadedDocument | ParseFailure),
        );
      }

      return parsed.get(path);
    },
    documents: (scope) => [...new Set([...session.documents(scope), ...[...staged.keys()].filter((path) => inScope(scope, path))])],
    streams: () => session.streams(),
  };
}

/**
 * reads a file's bytes
 * @param file absolute path
 * @returns the bytes, "unreadable" when the file exists but cannot be read, undefined when absent
 */
function readBytes(file: string): Uint8Array | "unreadable" | undefined {
  if (!existsSync(file)) return undefined;

  try {
    return readFileSync(file);
  } catch {
    return "unreadable";
  }
}

/**
 * parses one document, turning a parse error into its failure
 * @param path state-root-relative path
 * @param source the file's content, undefined when absent
 * @returns the document, its failure, or undefined for an absent file
 */
function parseDocument(
  path: string,
  source: string | undefined,
): LoadedDocument | ParseFailure | undefined {
  if (source === undefined) return undefined;

  try {
    return { path, document: parse(source) };
  } catch (exception) {
    // `parse` throws only ParseError for source text
    const failure = exception as ParseError;
    const line = failure.position?.line;

    return {
      path,
      ...(line === undefined ? {} : { line }),
      message: failure.message.replace(POSITION_SUFFIX, ""),
    };
  }
}

/** a stream argument: a Work ID, alone or under its `works/` or `archive/` folder; anything else could leave the state root */
const STREAM_ARGUMENT = /^(?:(?:works|archive)\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * resolves a stream argument to its directory
 * @param session the state root
 * @param stream a Work ID, or `works/<id>` or `archive/<id>`
 * @returns the scope, the refusal for an argument that is not a Work ID, or the streams that do exist when none matches
 */
export function resolveScope(
  session: StateSession,
  stream: string,
): { readonly scope: string } | { readonly known: readonly string[] } | { readonly invalid: string } {
  if (!STREAM_ARGUMENT.test(stream)) return { invalid: `stream '${stream}' is not a Work ID (lowercase words joined by hyphens)` };

  const id = stream.replace(/^(?:works|archive)\//, "");
  const scope = ["works", "archive"]
    .map((folder) => `${folder}/${id}`)
    .find((candidate) => lstatSync(join(session.root, candidate), { throwIfNoEntry: false })?.isDirectory());

  return scope === undefined ? { known: session.streams() } : { scope };
}

/**
 * tells whether a kind lives inside a stream
 * @param kind the document kind
 * @returns true when every location of the kind sits under `works/`
 */
export function isStreamKind(kind: DocumentKind): boolean {
  return STATE_DOCUMENTS[kind].paths.every((path) => path.startsWith("works/"));
}

/**
 * names a state document file by the part a reader types
 * @param kind the document kind
 * @param path state-root-relative path
 * @returns the path without its folders up to the kind's collection and without `.mdcx`
 */
export function slugOf(kind: DocumentKind, path: string): string {
  const stem = path.replace(/\.mdcx$/, "");

  if (kind === "memory") return posix.basename(posix.dirname(stem));

  if (kind === "history") return stem.replace(/^(?:(?:works|archive)\/[^/]+\/)?legacy\//, "");

  return posix.basename(stem);
}

/**
 * picks the documents a request addresses
 * @param session the state root
 * @param request the kind or path, scope, and slug
 * @returns one document, a listing of several, a legacy-stream refusal, or why none exists
 */
export function chooseDocument(session: StateSession, request: DocumentRequest): DocumentChoice {
  const { doc, scope } = request;

  if (doc.includes("/") || doc.endsWith(".mdcx")) return choosePath(session, request);

  if (!Object.hasOwn(STATE_DOCUMENTS, doc)) {
    return {
      status: "missing",
      message: `unknown document '${doc}'. Kinds: ${Object.keys(STATE_DOCUMENTS).join(", ")}`,
    };
  }

  const kind = doc as DocumentKind;
  const streamKind = isStreamKind(kind);
  const folder = STATE_DOCUMENTS[kind].paths.some((path) => path.startsWith("works/")) ? (scope ?? "") : "";

  if (streamKind && scope === undefined) {
    return { status: "missing", message: `${kind} lives in a stream; pass stream` };
  }

  const legacy =
    streamKind && scope !== undefined ? legacyPredecessor(session.root, `${scope}/state.mdcx`) : undefined;

  if (legacy !== undefined) return { status: "legacy_stream", issue: legacyStreamIssue(legacy) };

  const files = session
    .documents(folder)
    .filter((path) => kindForPath(path) === kind);

  return pick(session, kind, files, request.slug);
}

/**
 * resolves a path request against the stream and the state root
 * @param session the state root
 * @param request the request, whose `doc` holds a path
 * @returns the document, a legacy-stream refusal, or why none exists
 */
function choosePath(session: StateSession, request: DocumentRequest): DocumentChoice {
  const file = request.doc.endsWith(".mdcx") ? request.doc : `${request.doc}.mdcx`;
  const candidates = [
    ...(request.scope === undefined ? [] : [posix.normalize(posix.join(request.scope, file))]),
    posix.normalize(file),
  ];
  const inside = candidates.filter((path) => !path.startsWith("../") && !posix.isAbsolute(path));
  const found = inside.find((path) => session.content(path) !== undefined);
  const kind = found === undefined ? undefined : kindForPath(found);

  if (found !== undefined && kind !== undefined) return { status: "found", kind, path: found };

  const [first = file] = candidates;
  const legacy = legacyPredecessor(session.root, first);

  return legacy === undefined
    ? { status: "missing", message: `no state document at ${request.doc}` }
    : { status: "legacy_stream", issue: legacyStreamIssue(legacy) };
}

/**
 * narrows a kind's files to the one a reader means
 * @param session the state root
 * @param kind the document kind
 * @param files every file of the kind in the scope, sorted
 * @param slug what the reader named, if anything
 * @returns the document, a listing when the kind has several, or why none exists
 */
function pick(
  session: StateSession,
  kind: DocumentKind,
  files: readonly string[],
  slug: string | undefined,
): DocumentChoice {
  const [only] = files;
  const named = files.filter((path) => slugOf(kind, path) === slug);
  const current = files.filter((path) => posix.basename(path) === `${kind}.mdcx`);
  const chosen = slug === undefined ? (files.length === 1 ? [only] : current) : named;
  const [first] = chosen;

  if (first !== undefined && chosen.length === 1) return { status: "found", kind, path: first };

  if (slug !== undefined) {
    return {
      status: "missing",
      message: `no ${kind} named '${slug}'. Available: ${files.map((path) => slugOf(kind, path)).join(", ") || "none"}`,
    };
  }

  if (files.length > 0) return { status: "listing", kind, paths: files };

  const legacyRoot = existsSync(join(session.root, `${kind}.md`)) ? `; legacy ${kind}.md is listed as legacy state and not read` : "";

  return { status: "missing", message: `no ${kind} document${legacyRoot}` };
}

/**
 * words a parse failure the way an agent should see it
 * @param failure the failure
 * @returns `<path> does not parse at line N: <message>`
 */
export function describeParseFailure(failure: ParseFailure): string {
  const where = failure.line === undefined ? "" : ` at line ${failure.line}`;

  return `${failure.path} does not parse${where}: ${failure.message}`;
}

/**
 * tells whether a loaded result is a parse failure
 * @param loaded what a session returned
 * @returns true for a failure
 */
export function isParseFailure(loaded: LoadedDocument | ParseFailure): loaded is ParseFailure {
  return !("document" in loaded);
}

/**
 * loads the documents of a scope that parse, the stream's own `state.mdcx` first
 * @param session the state root
 * @param paths state-root-relative paths from a directory walk
 * @returns the parsed documents; a file that does not parse is left out
 */
export function parsedDocuments(session: StateSession, paths: readonly string[]): readonly LoadedDocument[] {
  return [...paths]
    .filter((path) => kindForPath(path) !== undefined)
    .sort((left, right) => Number(right.endsWith("/state.mdcx")) - Number(left.endsWith("/state.mdcx")))
    .flatMap((path) => {
      // a path from a directory walk exists
      const loaded = session.load(path) as LoadedDocument | ParseFailure;

      return isParseFailure(loaded) ? [] : [loaded];
    });
}
