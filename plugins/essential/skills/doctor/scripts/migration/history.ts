/**
 * builds the `state:history` document one legacy file yields (option E, D6):
 * content with no live home becomes a raw node, a history-only node, or a live
 * node type in the unverified form, each carrying the legacy line it came
 * from; every node is booked as a placed {@link Residue} so the plan accounts
 * for where each piece of legacy content went.
 */

import { posix } from "node:path";

import type { EntityBlockInput } from "../../../../scripts/state-codec.ts";
import type {
  ConvertContext,
  HistoryOutput,
  LegacyDocument,
  Placement,
  Residue,
  ResidueReason,
} from "./contract.ts";

type HistoryBlock = EntityBlockInput<"history">;

/** why legacy text stayed raw, as `state:raw.reason` spells it */
export type RawReason =
  "off-grammar" | "recomputed-field" | "unmapped-field" | "unmapped-section";

/** the residue reason a raw reason is booked under */
const RESIDUE_REASON: Readonly<Record<RawReason, ResidueReason>> = {
  "off-grammar": "unmapped_section",
  "recomputed-field": "unmapped_field",
  "unmapped-field": "unmapped_field",
  "unmapped-section": "unmapped_section",
};

/** a legacy time a raw or direction node may carry: an instant, or only a day */
export interface LegacyTime {
  readonly at: string;
  readonly atPrecision?: "day" | "hour" | "minute";
}

/** what a raw node says beyond its verbatim body */
export interface RawOptions {
  readonly intended?: string;
  readonly time?: LegacyTime;
  readonly actor?: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly facts?: readonly string[];
}

/** one legacy line span, 1-based and inclusive */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** a work ID: lowercase kebab-case, as `Slug` requires */
const WORK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** an ISO instant with seconds, as `Timestamp` requires */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/** a minute-precision instant the legacy text wrote without seconds */
const MINUTE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})Z?$/;

/** a calendar day */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * the history document path for a legacy file: `<scope>/legacy/<scope-relative path>.mdcx`
 * @param scope migration scope
 * @param legacyPath state-root-relative `.md` path
 * @returns state-root-relative `.mdcx` path a `state:history` location accepts
 */
export function historyPath(
  scope: ConvertContext["scope"],
  legacyPath: string,
): string {
  const local = scope === "" ? legacyPath : posix.relative(scope, legacyPath);

  return posix.join(scope, "legacy", local.replace(/\.md$/, ".mdcx"));
}

/**
 * reads a legacy time as written, never adding precision it did not state
 * @param text a time as the legacy text spelled it
 * @returns the instant or day, or undefined when the text is neither
 */
export function legacyTime(text: string): LegacyTime | undefined {
  const value = text.trim().replace(/^`|`$/g, "");

  if (INSTANT.test(value)) return { at: value };

  if (DAY.test(value)) return { at: value, atPrecision: "day" };

  const minute = MINUTE.exec(value);

  // `Timestamp` needs seconds, so a minute-precision stamp is written at second zero and `atPrecision` says the seconds were never stated
  return minute
    ? { at: `${minute[1]!}T${minute[2]!}:00Z`, atPrecision: "minute" }
    : undefined;
}

/** collects the nodes of one history document and the residue that books them */
export class HistoryBuilder {
  readonly path: string;
  readonly #document: LegacyDocument;
  readonly #lines: readonly string[];
  readonly #blocks: HistoryBlock[] = [];
  readonly #residue: Residue[] = [];
  readonly #refs = new Set<string>();
  readonly #workId?: string;
  readonly #migratedAt: string;
  readonly #source: string;
  #title?: string;

  /**
   * @param document the legacy file the history preserves
   * @param context the scope's converter context
   * @param workId the stream's Work ID, when the file belongs to one
   */
  constructor(
    document: LegacyDocument,
    context: ConvertContext,
    workId?: string,
  ) {
    this.path = historyPath(context.scope, document.path);
    this.#document = document;
    this.#lines = document.source.split(/\r?\n/);
    this.#workId =
      workId !== undefined && WORK_ID.test(workId) ? workId : undefined;
    this.#migratedAt = context.plannedAt;
    this.#source = posix.relative(posix.dirname(this.path), document.path);
  }

  /** whether any node or title was placed */
  get empty(): boolean {
    return this.#blocks.length === 0 && this.#title === undefined;
  }

  /**
   * gives the history document the legacy file's title as its leading heading,
   * for a file whose title no live document took (lead change 2)
   * @param text the title's plain text
   */
  title(text: string): void {
    this.#title = text.trim() || undefined;
  }

  /** the placed residue, one entry per node */
  get residue(): readonly Residue[] {
    return this.#residue;
  }

  /**
   * the verbatim legacy text of a span
   * @param span line span
   * @returns the lines joined, trimmed
   */
  text(span: Span): string {
    return this.#lines
      .slice(span.start - 1, span.end)
      .join("\n")
      .trim();
  }

  /**
   * places a raw node holding a span verbatim
   * @param span legacy line span
   * @param reason why no type fits
   * @param detail one sentence for the report
   * @param options what the node says beyond its body
   * @returns the node's ref
   */
  raw(
    span: Span,
    reason: RawReason,
    detail: string,
    options: RawOptions = {},
  ): string {
    const ref = this.#ref(`raw-${span.start}`);
    const fields =
      options.fields && Object.keys(options.fields).length
        ? options.fields
        : undefined;

    this.#place(
      {
        type: "raw",
        ref,
        attributes: {
          origin: { line: span.start },
          reason,
          ...(options.intended !== undefined && { intended: options.intended }),
          ...(options.time && { at: options.time.at }),
          ...(options.time?.atPrecision && {
            atPrecision: options.time.atPrecision,
          }),
          ...(options.actor !== undefined && { actor: options.actor }),
          ...(fields && { fields }),
        },
        body: this.text(span) || "(blank)",
      } as HistoryBlock,
      span,
      RESIDUE_REASON[reason],
      detail,
      "raw",
      options.facts,
    );

    return ref;
  }

  /**
   * places a live node type in the unverified form
   * @param span legacy line span
   * @param type node type without `state:`
   * @param ref the node's ref (its own family or `<type>-<slug>`)
   * @param attributes the type's attributes; `unmet` properties may be plain text or absent
   * @param unmet the properties the legacy text cannot meet
   * @param detail one sentence for the report
   * @param extra body and trace for the node
   * @param extra.body Markdown body
   * @param extra.origin legacy id, position, or original values beyond the line
   * @param extra.facts parity facts the node accounts for
   * @returns the ref
   */
  unverified(
    span: Span,
    type: string,
    ref: string,
    attributes: Readonly<Record<string, unknown>>,
    unmet: readonly [string, ...string[]],
    detail: string,
    extra: {
      readonly body?: string;
      readonly origin?: Readonly<Record<string, unknown>>;
      readonly facts?: readonly string[];
    } = {},
  ): string {
    const placed = this.#ref(ref);
    // the unverified form lets an unmet property be absent or plain text only, so a value the type refused is kept as its text
    const relaxed = Object.fromEntries(
      Object.entries(attributes).flatMap(([key, value]) => {
        if (!unmet.includes(key) || typeof value === "string")
          return value === "" ? [] : [[key, value]];

        return value === undefined ? [] : [[key, JSON.stringify(value)]];
      }),
    );

    this.#place(
      {
        type,
        ref: placed,
        attributes: {
          ...relaxed,
          verification: "unverified",
          unmet,
          origin: { ...extra.origin, line: span.start },
        },
        ...(extra.body && { body: extra.body }),
      } as HistoryBlock,
      span,
      "invalid_value",
      detail,
      "unverified",
      extra.facts,
    );

    return placed;
  }

  /**
   * places a node in its normal form: a history-only type, or a live type whose
   * properties validate but whose live document cannot hold it
   * @param span legacy line span
   * @param type node type without `state:`
   * @param ref the node's ref
   * @param attributes the type's attributes without `origin`
   * @param detail one sentence for the report
   * @param extra body, legacy trace beyond the line, and parity facts the node accounts for
   * @param extra.body Markdown body
   * @param extra.origin legacy trace beside the line
   * @param extra.facts parity facts the node accounts for
   * @returns the ref
   */
  node(
    span: Span,
    type: string,
    ref: string,
    attributes: Readonly<Record<string, unknown>>,
    detail: string,
    extra: {
      readonly body?: string;
      readonly origin?: Readonly<Record<string, unknown>>;
      readonly facts?: readonly string[];
    } = {},
  ): string {
    const placed = this.#ref(ref);

    this.#place(
      {
        type,
        ref: placed,
        attributes: { ...attributes, origin: { ...extra.origin, line: span.start } },
        ...(extra.body && { body: extra.body }),
      } as HistoryBlock,
      span,
      "unmapped_section",
      detail,
      "history-node",
      extra.facts,
    );

    return placed;
  }

  /**
   * the history document, when any node was placed
   * @returns the output, or undefined when the file left nothing for history
   */
  build(): HistoryOutput | undefined {
    if (this.empty) return undefined;

    return {
      path: this.path,
      input: {
        attributes: {
          schema: "essential.state/v1",
          ...(this.#workId && { workId: this.#workId }),
          source: { uri: this.#source, hash: this.#document.sha256 },
          migratedAt: this.#migratedAt,
        },
        blocks: this.#title === undefined ? this.#blocks : [{ prose: `# ${this.#title}` }, ...this.#blocks],
      } as HistoryOutput["input"],
    };
  }

  /**
   * a ref no earlier node of this document took: the wanted ref, else `<ref>-<n>`
   * @param wanted preferred ref
   * @returns a unique ref
   */
  #ref(wanted: string): string {
    let ref = wanted;

    for (let suffix = 2; this.#refs.has(ref); suffix += 1)
      ref = `${wanted}-${suffix}`;
    this.#refs.add(ref);

    return ref;
  }

  /**
   * appends a node and books it as placed residue
   * @param block the node
   * @param span legacy line span
   * @param reason residue reason
   * @param detail one sentence for the report
   * @param form placement form
   * @param facts parity facts the node accounts for
   */
  #place(
    block: HistoryBlock,
    span: Span,
    reason: ResidueReason,
    detail: string,
    form: Placement["form"],
    facts?: readonly string[],
  ): void {
    this.#blocks.push(block);
    this.#residue.push({
      path: this.#document.path,
      locator:
        span.start === span.end
          ? `L${span.start}`
          : `L${span.start}-L${span.end}`,
      reason,
      detail,
      ...(facts?.length && { facts }),
      placement: { form, path: this.path, ref: block.ref },
    });
  }
}
