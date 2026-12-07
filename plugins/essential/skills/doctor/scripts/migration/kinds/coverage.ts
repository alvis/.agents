/**
 * line bookkeeping every option-E converter shares: a converter marks each
 * legacy line it placed (live or history), and whatever it left unmarked
 * becomes a raw history node, so no legacy line is dropped unaccounted.
 */

import { posix } from "node:path";

import type { LegacyDocument, Residue } from "../contract.ts";
import type { HistoryBuilder, RawReason } from "../history.ts";
import type { LegacyMarkdown, Section } from "../legacy-markdown.ts";

/** the actor a legacy record that named no one links to */
export const UNRECORDED = "unrecorded";

/** the `unknown` actor node legacy approvals and directions link to */
export const UNRECORDED_ACTOR = {
  type: "actor",
  ref: UNRECORDED,
  attributes: { party: "unknown", name: "Unrecorded legacy actor" },
  body: "Stands in where a legacy file recorded an approval or a direction without naming who gave it.",
} as const;

/** lines of one legacy document a converter has placed */
export class Coverage {
  readonly #covered = new Set<number>();
  readonly #markdown: LegacyMarkdown;

  /**
   * @param markdown the read legacy document
   */
  constructor(markdown: LegacyMarkdown) {
    this.#markdown = markdown;
  }

  /**
   * marks a span placed
   * @param start first line, 1-based
   * @param end last line, inclusive
   */
  mark(start: number, end = start): void {
    for (let line = start; line <= end; line += 1) this.#covered.add(line);
  }

  /**
   * tells whether a line was placed
   * @param line 1-based line
   * @returns true once marked
   */
  has(line: number): boolean {
    return this.#covered.has(line);
  }

  /**
   * places every unmarked non-blank line as raw nodes, one per run of lines
   * that no heading of level 2 or higher interrupts
   * @param history the document's history
   * @param reason the raw reason
   * @param detail one sentence for the report
   */
  rawRest(history: HistoryBuilder, reason: RawReason, detail: string): void {
    const { lines } = this.#markdown;
    let run: { start: number; end: number } | undefined;
    const flush = (): void => {
      if (run) history.raw(run, reason, detail);
      run = undefined;
    };

    lines.forEach((text, index) => {
      const line = index + 1;

      if (/^#{1,2}\s/.test(text)) flush();

      if (this.#covered.has(line)) {
        flush();

        return;
      }

      if (text.trim() === "") return;

      run = run ? { start: run.start, end: line } : { start: line, end: line };
    });
    flush();
  }

  /**
   * places every unmarked non-blank line as preamble nodes (lead change 2), one
   * per run under the same heading, the heading kept as the first line of its
   * body; a run before any heading is the file's notes
   * @param history the document's history
   * @param detail one sentence for the report
   */
  preambleRest(history: HistoryBuilder, detail: string): void {
    const { lines } = this.#markdown;
    let heading = "notes";
    let run: { start: number; end: number; ref: string } | undefined;
    const flush = (): void => {
      if (run) history.node(run, "preamble", `preamble-${run.ref}`, {}, detail, { body: history.text(run) });
      run = undefined;
    };

    lines.forEach((text, index) => {
      const line = index + 1;
      const title = /^#{1,6}\s+(.*)$/.exec(text)?.[1];

      if (title !== undefined && !this.#covered.has(line)) {
        flush();
        heading = headingSlug(title.replace(/[`*_]/g, ""));
      }

      if (this.#covered.has(line)) {
        flush();

        return;
      }

      if (text.trim() === "") return;

      run = run ? { ...run, end: line } : { start: line, end: line, ref: heading };
    });
    flush();
  }
}

/** first four bytes of an AppleDouble (`._*`) resource-fork sidecar */
const APPLE_DOUBLE_MAGIC = [0x00, 0x05, 0x16, 0x07] as const;

/**
 * tells whether bytes are an AppleDouble sidecar, which is filesystem metadata whatever its name
 * @param bytes file bytes
 * @returns true when they open with the AppleDouble magic
 */
export function isAppleDouble(bytes: Uint8Array): boolean {
  return APPLE_DOUBLE_MAGIC.every((byte, index) => bytes[index] === byte);
}

/**
 * tells whether bytes are well-formed UTF-8
 * @param bytes file bytes
 * @returns true when they decode without a replacement
 */
export function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);

    return true;
  } catch {
    return false;
  }
}

/**
 * the root origin of a live document migrated from a legacy file: the legacy
 * path relative to the document's directory (R1) bound by its hash
 * @param document the legacy file
 * @param plannedAt the plan's clock
 * @param original legacy values the mapping changed, by attribute name
 * @returns the root `origin`
 */
export function rootOrigin(
  document: LegacyDocument,
  plannedAt: string,
  original: Readonly<Record<string, string>> = {},
): { source: { uri: string; hash: string }; migratedAt: string; original?: Record<string, string> } {
  const target = `${document.path}cx`;

  return {
    source: { uri: posix.relative(posix.dirname(target), document.path), hash: document.sha256 },
    migratedAt: plannedAt,
    ...(Object.keys(original).length && { original: { ...original } }),
  };
}

/**
 * a link from one state document to an actor of the state root
 * @param fromPath state-root-relative `.mdcx` path of the linking document
 * @param ref actor ref
 * @returns the relative `actors.mdcx#<ref>` link
 */
export function actorLink(fromPath: string, ref: string): string {
  return `${posix.relative(posix.dirname(fromPath), "actors.mdcx")}#${ref}`;
}

/**
 * the Markdown a section governs below its heading
 * @param markdown the read legacy document
 * @param section the section
 * @returns its body lines, trimmed; empty when it has none
 */
export function sectionText(markdown: LegacyMarkdown, section: Section): string {
  return markdown.lines.slice(section.line, section.range.end).join("\n").trim();
}

/**
 * a slug for a heading: lowercase words joined by `-`
 * @param title heading plain text
 * @returns the slug, `section` when the title has no word
 */
export function headingSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section"
  );
}

/**
 * refuses a file that is no Markdown at all: AppleDouble metadata or binary bytes
 * @param document legacy file
 * @returns the unconvertible conversion, or undefined for Markdown text
 */
export function notMarkdown(document: LegacyDocument): { status: "unconvertible"; residue: Residue[] } | undefined {
  // macOS writes `._<name>` sidecars as AppleDouble metadata, whatever bytes a truncated one is left holding
  const sidecar = /(?:^|\/)\._[^/]*$/.test(document.path);

  if (sidecar || isAppleDouble(document.bytes) || !isUtf8(document.bytes))
    return {
      status: "unconvertible",
      residue: [
        {
          path: document.path,
          locator: "L1",
          reason: "unsupported_document",
          detail: "filesystem metadata or binary content, not a state document; retained verbatim",
        },
      ],
    };

  return undefined;
}
