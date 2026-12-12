/**
 * the kind registry: one `KindMigration` per document kind, plus the
 * classifier that decides which kind, if any, a legacy file migrates to.
 * Add a kind with one import and one registry entry.
 */

import { kindForPath } from "../../../../../scripts/state-codec.ts";
import { metadataOf, readLegacyMarkdown } from "../legacy-markdown.ts";
import { charterMigration } from "./charter.ts";
import { isAppleDouble, isUtf8 } from "./coverage.ts";
import { discoveryMigration } from "./discovery.ts";
import { genericMigrations } from "./documents.ts";
import { journalMigration } from "./journal.ts";
import { streamMigration } from "./stream.ts";

import type { DocumentKind } from "../../../../../scripts/state-model.ts";
import type { KindMigration, LegacyDocument, Residue } from "../contract.ts";

/** the kind migrations by kind; a kind without one leaves its documents unsupported */
export type MigrationRegistry = {
  readonly [Kind in DocumentKind]?: KindMigration<Kind>;
};

/** which kind a legacy file migrates to, or why none accepts it */
export type Classification =
  | {
      readonly status: "supported";
      readonly kind: DocumentKind;
      /** state-root-relative `.mdcx` successor */
      readonly target: string;
    }
  | {
      readonly status: "unsupported";
      /** one `unsupported_document` entry covering the whole file */
      readonly residue: Residue;
    };

/** every kind migration that has landed */
export const registry: MigrationRegistry = {
  ...(genericMigrations as MigrationRegistry),
  charter: charterMigration,
  discovery: discoveryMigration,
  journal: journalMigration,
  stream: streamMigration,
};

/** a stream-glob location below the stream root: `works/<id>/state/<name>.md` or its archived twin */
const STREAM_CHILD = /^(?:works|archive)\/[^/]+\/state\/[^/]+\.md$/;

/**
 * decides the kind a legacy file migrates to, by its location and its content
 *
 * Content rules, each because a location alone misleads:
 * - bytes opening with the AppleDouble magic, or bytes that are not UTF-8, are
 *   filesystem metadata or binary data, never a state document, whatever their
 *   name (a `._<name>` sidecar never gets here: every state reader skips it);
 * - `works/<id>/state/<name>.md` matches the stream glob, but the legacy format
 *   made a file there a stream child only when it declares `State role`; one
 *   without that declaration is ad hoc notes (sync logs, monitors), which no
 *   stream schema describes, so it is retained and reported instead of forced
 *   into a stream document. The root `works/<id>/state.md` is the stream by
 *   location: the legacy format required it to exist as the task registry.
 * @param document legacy file
 * @returns the target kind, or an `unsupported_document` residue
 */
export function classify(
  document: Pick<LegacyDocument, "path" | "bytes" | "source">,
): Classification {
  const { path } = document;
  const unsupported = (detail: string, lines: number): Classification => ({
    status: "unsupported",
    residue: {
      path,
      locator: `L1-L${lines}`,
      reason: "unsupported_document",
      detail,
    },
  });

  if (isAppleDouble(document.bytes)) {
    return unsupported(
      "AppleDouble filesystem metadata, not a state document; retained verbatim",
      1,
    );
  }

  if (!isUtf8(document.bytes)) {
    return unsupported("binary content, not a Markdown state document; retained verbatim", 1);
  }

  // a final newline ends the last line rather than opening another
  const lines = Math.max(1, document.source.replace(/\r?\n$/, "").split(/\r?\n/).length);
  const target = `${path}cx`;
  const kind = path.endsWith(".md") ? kindForPath(target) : undefined;

  if (kind === undefined) {
    return unsupported("no state document kind lives at this location; retained verbatim", lines);
  }

  if (kind === "stream" && STREAM_CHILD.test(path) && !declaresStateRole(document)) {
    return unsupported(
      "ad hoc notes under state/ that declare no State role, so no stream document; retained verbatim",
      lines,
    );
  }

  return { status: "supported", kind, target };
}

/**
 * tells whether a document's leading metadata declares a `State role`
 * @param document legacy Markdown
 * @returns false also when the source is not Markdown the reader accepts
 */
function declaresStateRole(document: Pick<LegacyDocument, "path" | "source">): boolean {
  try {
    return metadataOf(readLegacyMarkdown(document), "State role") !== undefined;
  } catch {
    return false;
  }
}
