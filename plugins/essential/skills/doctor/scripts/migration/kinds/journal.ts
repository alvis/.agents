import { entitiesOf } from "../../../../../scripts/state-codec.ts";
import { STATE_DOCUMENTS } from "../../../../../scripts/state-model.ts";
import { HistoryBuilder, legacyTime } from "../history.ts";

import type {
  DocumentInput,
  EntityBlockInput,
  ProseBlock,
} from "../../../../../scripts/state-codec.ts";
import type {
  Conversion,
  ConvertContext,
  EvidenceOutput,
  KindMigration,
  LegacyDocument,
  ParityFacts,
  Residue,
} from "../contract.ts";

type EventInput = EntityBlockInput<"journal", "event">;

/** hex digits of the plan digest a sweep's evidence ref keeps: 48 bits keep a stream's few migration runs apart while the ref stays readable */
const SWEEP_REF_DIGITS = 12;

/**
 * names the evidence node a sweep's plan and backup become
 * @param planDigest hex SHA-256 of the plan
 * @param family the sweep family the ref names, `sweep` for a migration
 * @returns the `ev-<family>-<digest prefix>` ref
 */
export function sweepEvidenceRef(planDigest: string, family = "sweep"): string {
  return `ev-${family}-${planDigest.slice(0, SWEEP_REF_DIGITS)}`;
}

/** how a sweep other than a migration names and describes its evidence node */
export interface SweepEvidenceLabel {
  /** the node's ref; defaults to the migration's `ev-sweep-<digest prefix>` */
  readonly ref?: string;
  /** the node's summary; defaults to the migration's */
  readonly summary?: string;
}

/**
 * builds the evidence node the sweep event links: the run's plan and backup, bound to the plan digest;
 * the migration's commit writes it into the stream's `state.mdcx` in the same transaction as the journal
 * @param sweep the run's backup directory and plan digest
 * @param label the node's ref and summary, when not the migration's
 * @returns the evidence entity
 */
export function sweepEvidence(
  sweep: Pick<SweepEvent, "backupDir" | "planDigest">,
  label: SweepEvidenceLabel = {},
): EntityBlockInput<"stream", "evidence"> {
  const plan = {
    uri: `${sweep.backupDir.replace(/\/+$/, "")}/plan.json`,
    hash: sweep.planDigest,
  };

  return {
    type: "evidence",
    ref: label.ref ?? sweepEvidenceRef(sweep.planDigest),
    attributes: {
      summary: label.summary ?? "state migration plan and backup",
      locator: plan,
      inputs: [plan],
    },
  };
}

/** what the engine records about one migration run in each migrated stream's journal */
export interface SweepEvent {
  /** the plan's `plannedAt`, so a resumed apply reproduces identical bytes */
  readonly at: string;
  /** one sentence naming what the migration did to the stream */
  readonly summary: string;
  /** absolute or state-root-relative backup directory of the run */
  readonly backupDir: string;
  /** hex SHA-256 of the plan's canonical JSON, which `<backupDir>/plan.json` holds */
  readonly planDigest: string;
}

/** the actor and capability a migration sweep is booked under */
const SWEEPER = { actor: "doctor", capability: "essential:doctor" } as const;

const EVENT_REF = /^event-(\d+)-(\d+)$/;

const JOURNAL_PATH = /^works\/([^/]+)\/state\/(?:[^/]+-)?journal\.md$/;

/** the legacy line grammar: `- <ts> <actor>@<capability> rev:<N> <type> <subject>: <summary> [evidence: …] [invalidates: …]` */
const EVENT_LINE = /^- (\S+) ([^@\s]+)@(\S+) rev:(\d+) (\S+) (.+?): (.*\S)\s*$/;

/** a grammar line that never separated a subject from its summary with `: ` */
const SUBJECTLESS_LINE = /^- (\S+) ([^@\s]+)@(\S+) rev:(\d+) (\S+) (.*\S)\s*$/;

/** one trailing `[evidence: …]` or `[invalidates: …]` group */
const TRAILER = /\s*\[(evidence|invalidates): ([^\]]*)\]\s*$/;

const EVENT_SCHEMA = STATE_DOCUMENTS.journal.nodes["state:event"].attributes;

const EMPTY: ParityFacts = {
  ids: [],
  statuses: [],
  edges: [],
  evidence: [],
  links: [],
};

/** what a sweep other than a migration books differently */
export interface SweepBooking {
  /** the state revision the event is booked at; defaults to the highest already booked */
  readonly revision?: number;
  /** the journal-relative link to the sweep's evidence node; defaults to the migration's node in `state.mdcx` */
  readonly evidence?: string;
  /** the evidence the sweep moved between documents */
  readonly moves?: NonNullable<EventInput["attributes"]["moves"]>;
}

/**
 * appends one `sweep` event (Doctor: bulk repair is `sweep`, never `status`), by default the migration's own
 * @param input the journal
 * @param sweep the run's clock, summary, backup directory, and plan digest
 * @param booking the revision, evidence link, and moves, when not the migration's
 * @returns the journal with one more event, numbered after the highest state revision already booked unless a revision is named
 */
export function appendSweepEvent(
  input: DocumentInput<"journal">,
  sweep: SweepEvent,
  booking: SweepBooking = {},
): DocumentInput<"journal"> {
  const event: EventInput = {
    type: "event",
    ref: nextEventRef(input, booking.revision),
    attributes: {
      at: sweep.at,
      ...SWEEPER,
      eventType: "sweep",
      subject: input.attributes.workId,
      summary: sweep.summary,
      evidence: [booking.evidence ?? `../state.mdcx#${sweepEvidenceRef(sweep.planDigest)}`],
      ...(booking.moves && { moves: booking.moves }),
    },
  };

  return { attributes: input.attributes, blocks: [...input.blocks, event] };
}

/**
 * picks the next `event-<stateRevision>-<sequence>` ref: the named revision, else the highest
 * already booked (`1` for an empty journal), and the next unused sequence in it
 * @param input the journal
 * @param named the state revision to book at
 * @returns a ref no existing event carries
 */
function nextEventRef(input: DocumentInput<"journal">, named?: number): string {
  const booked = input.blocks.flatMap((block) => {
    const match = "ref" in block ? EVENT_REF.exec(block.ref) : null;

    return match ? [[Number(match[1]), Number(match[2])] as const] : [];
  });
  const revision = named ?? Math.max(1, ...booked.map(([value]) => value));
  const sequence = Math.max(
    0,
    ...booked.filter(([value]) => value === revision).map(([, value]) => value),
  );

  return `event-${revision}-${sequence + 1}`;
}

/**
 * scans one legacy line for the parity facts it carries, with its own pattern
 * rather than the converter's parser: the grammar's `[evidence: …]` and
 * `[invalidates: …]` trailers end the line, so they come off first, and only
 * the rest splits into type, subject, and summary
 * @param line one legacy journal line
 * @returns the event identity and evidence facts of a grammar line
 */
function scanLine(line: string): ParityFacts {
  const trailer = /\s*\[(evidence|invalidates): ([^\]]*)\]\s*$/;
  const texts: string[] = [];
  let head = line;

  for (let match = trailer.exec(head); match; match = trailer.exec(head)) {
    if (match[1] === "evidence") texts.unshift(match[2] ?? "");
    head = head.slice(0, match.index);
  }

  const event =
    /^- (\S+) \S+?@\S+ rev:\d+ (\S+) (.+?): .*\S/.exec(head) ??
    // a line with no `<subject>: ` still names its time and type; its subject is empty
    /^- (\S+) \S+?@\S+ rev:\d+ (\S+)()(?:\s|$)/.exec(head);

  if (!event) return EMPTY;

  const id = `event:${event[1]}|${event[2]}|${event[3]}`;

  return { ...EMPTY, ids: [id], evidence: texts.map((text) => `${id}~${normalize(text)}`) };
}

/**
 * collapses whitespace so evidence text compares across encodings
 * @param text evidence text
 * @returns the trimmed single-spaced text
 */
function normalize(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/**
 * splits a summary's trailing evidence and invalidation groups off
 * @param tail everything after `<subject>: `
 * @returns the summary text, evidence texts, and invalidated names in source order
 */
function splitTrailers(tail: string): {
  summary: string;
  evidence: string[];
  invalidates: string[];
} {
  const evidence: string[] = [];
  const invalidates: string[] = [];
  let summary = tail;

  for (
    let match = TRAILER.exec(summary);
    match;
    match = TRAILER.exec(summary)
  ) {
    const [whole, field, value = ""] = match;

    (field === "evidence" ? evidence : invalidates).unshift(value.trim());
    summary = summary.slice(0, summary.length - whole.length);
  }

  return {
    summary: summary.trim(),
    evidence,
    invalidates: invalidates
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter(Boolean),
  };
}

/** an event line's parts as the grammar splits them */
interface ParsedLine {
  readonly at: string;
  readonly actor: string;
  readonly capability: string;
  readonly revision: number;
  readonly eventType: string;
  readonly subject: string;
  readonly summary: string;
  readonly evidence: readonly string[];
  readonly invalidates: readonly string[];
}

/**
 * reads the event time each grammar line of a legacy journal records; prose and off-grammar bullets record none
 * @param source the journal's text
 * @returns each grammar line's `at` as written, with its 1-based line, in file order
 */
export function legacyEventTimes(source: string): { readonly at: string; readonly line: number }[] {
  return source.split(/\r?\n/).flatMap((text, index) => {
    const parsed = text.startsWith("- ") ? parseLine(text) : undefined;

    return parsed ? [{ at: parsed.at, line: index + 1 }] : [];
  });
}

/**
 * splits one grammar line into its parts
 * @param line the legacy line
 * @returns the parts, or nothing when the line does not follow the grammar
 */
function parseLine(line: string): ParsedLine | undefined {
  // the trailers end the line, so they come off before the subject split: a `: ` inside `[evidence: …]` is no subject end
  const { summary: head, evidence, invalidates } = splitTrailers(line);
  const match = EVENT_LINE.exec(head);
  const subjectless = match ? undefined : SUBJECTLESS_LINE.exec(head);

  // the subject stays empty, so the event schema refuses it and the line is kept unverified with `subject` unmet
  if (subjectless) {
    const [, at = "", actor = "", capability = "", revision = "", eventType = "", tail = ""] = subjectless;

    return { at, actor, capability, revision: Number(revision), eventType, subject: "", summary: tail.trim(), evidence, invalidates };
  }

  if (!match) return undefined;

  const [
    ,
    at = "",
    actor = "",
    capability = "",
    revision = "",
    eventType = "",
    subject = "",
    tail = "",
  ] = match;

  return {
    at,
    actor,
    capability,
    revision: Number(revision),
    eventType,
    subject,
    summary: tail.trim(),
    evidence,
    invalidates,
  };
}

/** the start of the pre-grammar form `- <ts> <actor> <subject>: …`, whose actor a raw node keeps */
const PRE_GRAMMAR = /^- (\S+) ([A-Za-z][\w-]*) [^:@]{1,60}?: /;

/** the whole pre-grammar line: stamp, actor, subject, and summary */
const PRE_GRAMMAR_FULL = /^- (\S+) ([A-Za-z][\w-]*) ([^:@]{1,60}?): (.*)$/;

/** a leading stamp on an off-grammar bullet */
const LEADING_STAMP =
  /^- (\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?Z?)?)\b/;

/** what converting the journal's lines collects */
interface Collected {
  readonly blocks: (ProseBlock | EventInput)[];
  readonly residue: Residue[];
  readonly rootEvidence: EvidenceOutput[];
}

/** what converting each line of one journal shares */
interface JournalWalk {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly history: HistoryBuilder;
  /** next sequence per state revision */
  readonly sequences: Map<number, number>;
  /** blocks, residue, and root evidence so far */
  readonly collected: Collected;
}

/**
 * converts one grammar line: a live event when the schema accepts it, else an unverified history event
 * @param parsed the line's parts
 * @param lineNumber 1-based line number
 * @param state the document, context, history, sequences, and collected output
 */
function convertEvent(
  parsed: ParsedLine,
  lineNumber: number,
  state: JournalWalk,
): void {
  const { document, history, sequences, collected } = state;
  const evidence = eventEvidence(parsed, lineNumber, state);
  const attributes = {
    at: parsed.at,
    actor: parsed.actor,
    capability: parsed.capability,
    eventType: parsed.eventType,
    subject: parsed.subject,
    summary: parsed.summary,
    ...(parsed.invalidates.length ? { invalidates: parsed.invalidates } : {}),
  };
  const live = {
    ...attributes,
    ...(evidence.length
      ? { evidence: evidence.map(({ ref }) => `../state.mdcx#${ref}`) }
      : {}),
  };
  const verdict = EVENT_SCHEMA.safeParse(live);

  collected.rootEvidence.push(...evidence);
  // the evidence text moved to the root's evidence nodes whether the event stays live or goes to history
  collected.residue.push(...unboundEvidence(document, lineNumber, evidence));

  if (verdict.success) {
    const sequence = (sequences.get(parsed.revision) ?? 0) + 1;

    sequences.set(parsed.revision, sequence);
    collected.blocks.push({
      type: "event",
      ref: `event-${parsed.revision}-${sequence}`,
      attributes: live,
    } as EventInput);

    return;
  }

  const unmet = [
    ...new Set(verdict.error.issues.map((issue) => String(issue.path[0]))),
  ] as [string, ...string[]];

  history.unverified(
    { start: lineNumber, end: lineNumber },
    "event",
    `event-${parsed.revision}-${lineNumber}`,
    {
      ...attributes,
      ...(evidence.length
        ? { evidence: evidence.map(({ ref }) => `../../state.mdcx#${ref}`) }
        : {}),
    },
    unmet,
    `journal event refuses ${unmet.join(", ")}; kept unverified, the value is not invented`,
  );
}

/**
 * builds the stream root's evidence nodes for a grammar line's evidence, each pointing at the retained legacy journal
 * @param parsed the line's parts
 * @param lineNumber 1-based line number
 * @param state the document and context
 * @returns one evidence node per evidence text
 */
function eventEvidence(parsed: ParsedLine, lineNumber: number, state: JournalWalk): EvidenceOutput[] {
  const { document, context } = state;
  const locator = {
    uri: context.retainedPath(document.path),
    hash: document.sha256,
  };

  return parsed.evidence.map((text, index) => ({
    type: "evidence" as const,
    ref:
      parsed.evidence.length > 1
        ? `ev-journal-${lineNumber}-${index + 1}`
        : `ev-journal-${lineNumber}`,
    attributes: { summary: text, locator, inputs: [locator] },
  }));
}

/**
 * books each evidence text that was never bound to a revision or hash
 * @param document the legacy journal
 * @param lineNumber 1-based line number
 * @param evidence the line's evidence nodes
 * @returns one residue per evidence node
 */
function unboundEvidence(document: LegacyDocument, lineNumber: number, evidence: readonly EvidenceOutput[]): Residue[] {
  // the residue explains no fact: the evidence must reach the stream root's decoded evidence node, which parity reads
  return evidence.map(({ ref, attributes: { summary } }) => ({
    path: document.path,
    locator: `L${lineNumber}`,
    reason: "unbound_evidence" as const,
    detail: `evidence "${summary}" was never bound to a revision or hash; ${ref} points at the retained legacy journal`,
  }));
}

/**
 * converts a legacy `state/journal.md` or `state/*-journal.md`: a grammar line
 * the schema accepts is a live event; a grammar line it refuses is an
 * unverified history event; any other bullet is a raw history node; other
 * lines stay as prose
 * @param document the legacy journal
 * @param context the scope's converter context
 * @returns the converted journal with its history document and root evidence, or unconvertible when its path names no Work ID
 */
function convert(
  document: LegacyDocument,
  context: ConvertContext,
): Conversion<"journal"> {
  const workId = JOURNAL_PATH.exec(document.path)?.[1];

  if (!workId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(workId)) return unlocatedJournal(document);

  const history = new HistoryBuilder(document, context, workId);
  const collected: Collected = { blocks: [], residue: [], rootEvidence: [] };
  const walk: JournalWalk = { document, context, history, sequences: new Map(), collected };
  let prose: string[] = [];
  const flush = (): void => {
    const text = prose.join("\n").trim();

    if (text) collected.blocks.push({ prose: text });
    prose = [];
  };

  document.source.split(/\r?\n/).forEach((line, index) => {
    if (!line.startsWith("- ")) {
      prose.push(line);

      return;
    }

    flush();
    const parsed = parseLine(line);

    if (parsed) convertEvent(parsed, index + 1, walk);
    else convertOffGrammarLine(line, index + 1, history);
  });
  flush();

  const output = history.build();

  return {
    status: "converted",
    kind: "journal",
    input: {
      attributes: { schema: "essential.state/v1", workId },
      blocks: collected.blocks,
    },
    residue: [...collected.residue, ...history.residue],
    ...(output && { history: output }),
    ...(collected.rootEvidence.length && {
      rootEvidence: collected.rootEvidence,
    }),
  };
}

/**
 * refuses a journal whose location names no valid Work ID
 * @param document the legacy journal
 * @returns the unconvertible conversion
 */
function unlocatedJournal(document: LegacyDocument): Conversion<"journal"> {
  return {
    status: "unconvertible",
    residue: [
      {
        path: document.path,
        locator: "L1",
        reason: "invalid_value",
        detail: "the journal's location names no valid Work ID",
      },
    ],
  };
}

/**
 * keeps a bullet off the event grammar in history: a pre-grammar line unverified, any other raw
 * @param line the bullet
 * @param lineNumber 1-based line number
 * @param history the journal's history document
 */
function convertOffGrammarLine(line: string, lineNumber: number, history: HistoryBuilder): void {
  const stamp = LEADING_STAMP.exec(line)?.[1];
  const time = stamp === undefined ? undefined : legacyTime(stamp);
  const pre = PRE_GRAMMAR_FULL.exec(line);
  const actor = PRE_GRAMMAR.exec(line)?.[2];
  const facts = scanLine(line);

  // the pre-grammar form states a time, an actor, a subject, and a summary; only capability and event type were never written
  if (pre && time) {
    const exact = time.atPrecision === undefined;
    const unmet = (exact ? ["capability", "eventType"] : ["at", "capability", "eventType"]) as [string, ...string[]];

    history.unverified(
      { start: lineNumber, end: lineNumber },
      "event",
      `event-line-${lineNumber}`,
      { at: exact ? time.at : pre[1]!, actor: pre[2]!, subject: pre[3]!.trim(), summary: pre[4]!.trim() || pre[3]!.trim() },
      unmet,
      `pre-grammar journal line names no capability or event type${exact ? "" : ", and its time has no seconds"}; kept unverified`,
    );

    return;
  }

  history.raw(
    { start: lineNumber, end: lineNumber },
    "off-grammar",
    "journal line does not follow the `<ts> <actor>@<capability> rev:<N> <type> <subject>: <summary>` grammar",
    {
      intended: "event",
      ...(time && { time }),
      ...(actor && { actor }),
      facts: [...facts.ids, ...facts.evidence],
    },
  );
}

export const journalMigration: KindMigration<"journal"> = {
  kind: "journal",
  convert,
  legacyFacts: (document) => {
    const scanned = document.source.split(/\r?\n/).map(scanLine);

    return {
      ...EMPTY,
      ids: scanned.flatMap((facts) => facts.ids),
      evidence: scanned.flatMap((facts) => facts.evidence),
    };
  },
  convertedFacts: (document, outputs) => {
    const events = entitiesOf(document, "event").map(({ attributes }) => ({
      id: `event:${attributes.at}|${attributes.eventType}|${attributes.subject ?? ""}`,
      evidence: attributes.evidence ?? [],
    }));

    return {
      ...EMPTY,
      ids: events.map(({ id }) => id),
      // an evidence link counts by the text of the decoded stream-root node it names; a link no such node answers stays a link, which no legacy fact matches
      evidence: events.flatMap(({ id, evidence }) =>
        evidence.map((link) => {
          const text = outputs?.rootEvidence?.get(link.slice(link.indexOf("#") + 1));

          return `${id}~${normalize(text ?? link)}`;
        }),
      ),
    };
  },
};
