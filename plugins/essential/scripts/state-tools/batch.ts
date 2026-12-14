/**
 * the batch machinery behind `state_read` items and `state_find` searches: the caps, the reply layout, the overall
 * status, and the checks both tools make before running a batch. It imports neither engine, so each engine can use it.
 */

import { resolveScope } from "./documents.ts";

import type { StateIssue } from "../state-codec/document.ts";
import type { StateSession } from "./documents.ts";

/** most items in one batch: the largest multi-read loop observed in the replayed sessions was 20 items */
export const MAX_ITEMS = 20;

/** most characters in one batch reply: the p99 accepted `state_read` result in the replayed sessions was 22.8k characters */
export const REPLY_BUDGET = 24_000;

/** the status a batch gives an item it did not run because the reply budget was spent */
const TRUNCATED = "truncated";

/**
 * statuses from the one that most needs the agent's attention to the one that least does, so a batch of mixed
 * outcomes reports the worst: a refusal or an unreadable document is a defect to act on, an empty result only an answer
 */
const SEVERITY: readonly string[] = ["refused", "parse_error", "legacy_stream", TRUNCATED, "unsupported", "not_found", "empty"];

/** what one item of a batch came to */
export interface BatchItemResult<Status extends string = string> {
  /** how the item ended */
  readonly status: Status;
  /** the item's reply */
  readonly text: string;
  /** the refusal behind a `legacy_stream` status */
  readonly issues?: readonly StateIssue[];
}

/** the machine form of one item's outcome */
export interface BatchEntry<Status extends string = string> {
  /** the item's label, its 1-based index when it named none */
  readonly label: string;
  /** how the item ended */
  readonly status: Status;
}

/** what a batch comes to */
export interface BatchOutcome<Status extends string = string> extends BatchItemResult<Status | "truncated"> {
  /** one entry per item in input order */
  readonly results: readonly BatchEntry<Status | "truncated">[];
}

/**
 * runs the items of a batch in order and lays out the reply
 * @param labels the label of each item
 * @param run runs one item by its index
 * @returns one section per item, a status per item, and an overall status
 */
export function runBatch<Status extends string>(
  labels: readonly string[],
  run: (index: number) => BatchItemResult<Status>,
  hooks: BatchHooks = {},
): BatchOutcome<Status> {
  const finished: BatchItemResult<Status>[] = [];
  const sections: string[] = [];
  const total = labels.length;
  const size = (parts: readonly string[]): number => parts.join("\n").length;

  for (const index of labels.keys()) {
    // the first item is kept whole whatever its size, so a batch always answers something; the rest wait for a later call
    // an item is not run once the notice for the rest would no longer fit, so a spent budget costs nothing more
    if (index > 0 && size([...sections, noticeOf(labels, index + 1, hooks.noun)]) > REPLY_BUDGET) break;

    const item = run(index);
    const section = sectionOf(labels, index, item.status, item.text);
    // what the rest of the batch costs when it is dropped from the next item on
    const rest = index + 1 < total ? [noticeOf(labels, index + 2, hooks.noun)] : [];

    if (index > 0 && size([...sections, section, ...rest]) > REPLY_BUDGET) {
      // what the dropped item recorded while it ran is not in the reply
      hooks.discard?.(index);
      break;
    }

    finished.push(item);
    sections.push(section);
  }

  const dropped = total - finished.length;
  const issues = finished.flatMap((item) => item.issues ?? []);
  const statuses = [...finished.map((item) => item.status), ...Array.from({ length: dropped }, () => TRUNCATED)];
  // `ok` ranks last, so a batch of ok items is ok and any other outcome outranks it
  const worst = [...SEVERITY, "ok"].find((status) => statuses.includes(status as Status));

  return {
    status: worst as Status | "truncated",
    text:
      total === 1
        ? (finished[0] as BatchItemResult<Status>).text
        : [...sections, ...(dropped > 0 ? [noticeOf(labels, finished.length + 1, hooks.noun)] : [])].join("\n"),
    results: statuses.map((status, index) => ({ label: labels[index] as string, status: status as Status | "truncated" })),
    ...(issues.length === 0 ? {} : { issues }),
  };
}

/** how a batch names itself and cleans up after an item it drops */
export interface BatchHooks {
  /** the noun the notice uses for what it lists when the labels name the items, such as `ref`; the notice names the dropped labels */
  readonly noun?: string;
  /** called with the index of an item that ran and was then dropped for the budget, to undo what it recorded */
  readonly discard?: (index: number) => void;
}

/**
 * words the one notice that stands for every item a batch dropped
 * @param labels the label of every item
 * @param first the 1-based index of the first dropped item
 * @param noun the noun of an item that is named by its label, when it has one
 * @returns the notice
 */
function noticeOf(labels: readonly string[], first: number, noun?: string): string {
  const last = labels.length;
  const range = first === last ? `${first}` : `${first}..${last}`;

  if (noun !== undefined) return `## ${range} · ${TRUNCATED}\ncontinue with ${noun} ${labels.slice(first - 1).join(", ")}`;

  return first === last
    ? `## ${first} · ${TRUNCATED}\ncontinue with item ${first}`
    : `## ${first}..${last} · ${TRUNCATED}\ncontinue with items ${first}..${last}`;
}

/**
 * lays out one item's reply under its header
 * @param labels the labels of the batch
 * @param index the item
 * @param status how the item ended
 * @param text the item's reply
 * @returns `## <label>` with ` · <status>` when the status is not ok, then the reply
 */
function sectionOf(labels: readonly string[], index: number, status: string, text: string): string {
  return `## ${labels[index]}${status === "ok" ? "" : ` · ${status}`}\n${text}`;
}

/**
 * the labels of a batch: each item's own, or its 1-based index
 * @param items the items
 * @returns one label per item
 */
export function labelsOf(items: readonly { readonly label?: unknown }[]): readonly string[] {
  return items.map((item, index) => (typeof item.label === "string" && item.label !== "" ? item.label : String(index + 1)));
}

/**
 * words the refusal of a list longer than the cap, for the lists of items, searches, and refs alike
 * @param field the field that lists
 * @param count how many it listed
 * @returns the refusal
 */
export function overCap(field: string, count: number): string {
  return `${field} takes at most ${MAX_ITEMS} items, got ${count}`;
}

/**
 * checks what a batch call must satisfy before any item runs
 * @param session the state root
 * @param input the call
 * @param field the field that lists the items, `items` or `searches`
 * @param known every field the call may carry besides the list
 * @returns the reply that refuses the whole batch, undefined when the batch is well formed
 */
export function batchRefusal(
  session: StateSession,
  input: object,
  field: "items" | "searches",
  known: ReadonlySet<string>,
): { readonly status: "refused" | "not_found"; readonly text: string } | undefined {
  const items = (input as Readonly<Record<string, unknown>>)[field];

  if (!Array.isArray(items) || items.length === 0) return { status: "refused", text: `${field} needs at least one item` };

  if (items.length > MAX_ITEMS) return { status: "refused", text: overCap(field, items.length) };

  const unknown = Object.keys(input).find((key) => key !== field && !known.has(key));

  if (unknown !== undefined) return { status: "refused", text: `unknown field '${unknown}'. Fields: ${[...known, field].join(", ")}` };

  const stream = (input as { readonly stream?: string }).stream;

  if (stream === undefined) return undefined;

  const resolved = resolveScope(session, stream);

  if ("invalid" in resolved) return { status: "refused", text: resolved.invalid };

  return "known" in resolved
    ? { status: "not_found", text: `no stream '${stream}'. Streams: ${resolved.known.join(", ") || "none"}` }
    : undefined;
}

/**
 * names the first field of an item that the tool does not take
 * @param item the item without its label
 * @param known the fields the tool takes
 * @returns the refusal, undefined when every field is known
 */
export function unknownField(item: object, known: ReadonlySet<string>): string | undefined {
  const unknown = Object.keys(item).find((key) => key !== "label" && !known.has(key));

  return unknown === undefined ? undefined : `unknown field '${unknown}'. Fields: label, ${[...known].join(", ")}`;
}

/**
 * tells whether an item is a plain object
 * @param item the item
 * @returns true for an object that is not an array or null
 */
export function isRecord(item: unknown): item is Readonly<Record<string, unknown>> {
  return typeof item === "object" && item !== null && !Array.isArray(item);
}
