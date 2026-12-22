import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { onTestFinished } from "vitest";

import { decodeDocument, encodeDocument } from "../../../scripts/state-codec.ts";

import type {
  AnyDecodedDocument,
  DecodedDocument,
} from "../../../scripts/state-codec.ts";
import type { DocumentKind } from "../../../scripts/state-model.ts";

/** one diagnosis as `state-doctor --json` prints it */
export interface Finding {
  readonly severity: "error" | "warning" | "info";
  readonly work: string;
  readonly check: string;
  readonly message: string;
  readonly fix?: string;
  readonly path?: string;
  readonly ref?: string;
}

/** a doctor run's exit code, findings, and raw streams */
export interface DoctorRun {
  readonly status: number;
  readonly findings: readonly Finding[];
  readonly stdout: string;
  readonly stderr: string;
}

type Attributes = Record<string, unknown>;
type Block = AnyDecodedDocument["blocks"][number];
/** a root child as a test writes it, before the codec validates it */
type BlockInput =
  | Block
  | {
      readonly type: string;
      readonly ref: string;
      readonly attributes: Attributes;
      readonly body?: string;
    };

const doctor = resolve(import.meta.dirname, "state-doctor");
const examples = resolve(import.meta.dirname, "../../../examples/state");
const DAY_MS = 86_400_000;

/**
 * an instant a whole number of days before now
 * @param days days back
 * @returns UTC ISO-8601 instant without milliseconds
 */
export function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString().replace(/\.\d+Z$/, "Z");
}

/**
 * decodes one shipped example
 * @param kind document kind, which names the example file
 * @returns the decoded example
 */
function example<Kind extends DocumentKind>(kind: Kind): DecodedDocument<Kind> {
  const result = decodeDocument(
    readFileSync(join(examples, `${kind}.mdcx`), "utf8"),
    kind,
    `${kind}.mdcx`,
  );

  if (result.status !== "decoded") throw new Error(`${kind} example is invalid`);

  return result.document;
}

/** a state root under a temporary directory, removed after the test */
export class StateRoot {
  readonly root: string;

  constructor() {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), "state-doctor-")));
    onTestFinished(() => rmSync(this.root, { recursive: true, force: true }));
  }

  /**
   * writes raw bytes at a state-root-relative path
   * @param path state-root-relative path
   * @param content file content
   * @returns the absolute path
   */
  file(path: string, content: string | Buffer): string {
    const absolute = join(this.root, path);

    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);

    return absolute;
  }

  /**
   * encodes and writes one document
   * @param path state-root-relative path
   * @param kind document kind
   * @param attributes front-matter attributes
   * @param blocks root children
   */
  document(
    path: string,
    kind: DocumentKind,
    attributes: Attributes,
    blocks: readonly BlockInput[],
  ): void {
    this.file(
      path,
      encodeDocument(kind, { attributes, blocks } as Parameters<
        typeof encodeDocument
      >[1]),
    );
  }

  /**
   * writes a valid overview whose rows are built from the example row
   * @param rows row attribute overrides keyed by Work ID
   */
  overview(rows: Readonly<Record<string, Attributes>>): void {
    const source = example("overview");
    const template = source.blocks.find(
      (block) => "type" in block && block.type === "stream-row",
    ) as Extract<Block, { type: string }>;
    const { location: _location, documentations: _documentations, ...base } =
      template.attributes as Attributes;

    this.document("overview.mdcx", "overview", { ...source.attributes }, [
      { prose: "# Project overview" },
      ...Object.entries(rows).map(([workId, overrides]) => ({
        ...template,
        ref: `stream-${workId}`,
        attributes: {
          ...base,
          state: `works/${workId}/state.mdcx`,
          ...overrides,
        },
      })),
    ] as Block[]);
  }
}

/** options for one fixture stream */
export interface StreamOptions {
  /** stream root attribute overrides; `undefined` deletes a key */
  readonly root?: Attributes;
  /** keeps only blocks of these entity types plus prose and the evidence nodes they link */
  readonly keep?: readonly string[];
  /** replaces the completion entity's attributes */
  readonly completion?: Attributes;
  /** replaces the submission entity's attributes */
  readonly submission?: Attributes;
  /** charter attribute overrides, or false for no charter */
  readonly charter?: Attributes | false;
  /** instants of the journal's status events; empty writes no journal */
  readonly statusAt?: readonly string[];
  /** appends a parking entity with these attributes, writing the example approvals and actors its approval link reaches */
  readonly parking?: Attributes;
}

/**
 * the example stream's blocks narrowed and patched to what one fixture keeps
 * @param source the decoded example stream
 * @param options per-test overrides
 * @param completedAt the completion instant the kept completion records
 * @returns the fixture's blocks
 */
function fixtureBlocks(source: DecodedDocument<"stream">, options: StreamOptions, completedAt: string): Block[] {
  return source.blocks
    .filter(
      (block) =>
        !("type" in block) ||
        block.type === "evidence" ||
        (options.keep ?? ["task", "submission", "completion"]).includes(block.type),
    )
    .map((block) => {
      if (!("type" in block)) return block;
      // acceptance links point at the example charter's criterion
      if (block.type === "task")
        return { ...block, attributes: { ...block.attributes, acceptance: [] } };
      if (block.type === "completion")
        return {
          ...block,
          // the example's decision dispositions link to records this fixture omits
          attributes: options.completion ?? {
            ...block.attributes,
            completedAt,
            decisionDispositions: [],
          },
        };
      if (block.type === "submission" && options.submission)
        return { ...block, attributes: options.submission };

      return block;
    }) as Block[];
}

/**
 * writes the stream's journal with one status event per instant; no instants write no journal
 * @param state target state root
 * @param workId stream identity
 * @param statusAt instants of the status events
 */
function journal(state: StateRoot, workId: string, statusAt: readonly string[]): void {
  if (statusAt.length)
    state.document(
      `works/${workId}/state/journal.mdcx`,
      "journal",
      { schema: "essential.state/v1", workId },
      statusAt.map((at, index) => ({
        type: "event",
        ref: `event-1-${index + 1}`,
        attributes: {
          at,
          actor: "main-agent",
          capability: "pm",
          eventType: "status",
          subject: workId,
          summary: "Moved",
        },
        body: "",
      })) as Block[],
    );
}

/**
 * writes a valid completed stream derived from the shipped examples
 * @param state target state root
 * @param workId stream identity
 * @param options per-test overrides
 * @returns the absolute stream directory
 */
export function stream(
  state: StateRoot,
  workId: string,
  options: StreamOptions = {},
): string {
  const work = `works/${workId}`;
  const source = example("stream");
  const completedAt = options.statusAt?.at(-1) ?? daysAgo(1);
  const blocks = fixtureBlocks(source, options, completedAt);
  const rootAttributes = Object.fromEntries(
    Object.entries({ ...source.attributes, workId, ...options.root }).filter(
      ([, value]) => value !== undefined,
    ),
  );
  const parking = options.parking && [
    { type: "parking", ref: "parking", attributes: options.parking, body: "" } as Block,
  ];

  state.document(`${work}/state.mdcx`, "stream", rootAttributes, [...blocks, ...(parking ?? [])]);

  if (parking) {
    const approvals = example("approvals");
    const actors = example("actors");

    state.document(`${work}/approvals.mdcx`, "approvals", { ...approvals.attributes, workId }, approvals.blocks as Block[]);
    state.document("actors.mdcx", "actors", actors.attributes, actors.blocks as Block[]);
  }

  if (options.charter !== false) {
    const charter = example("charter");

    state.document(
      `${work}/goal.mdcx`,
      "charter",
      {
        ...charter.attributes,
        workId,
        specification: { sourceKind: "none", verificationStatus: "not-applicable" },
        ...options.charter,
      },
      charter.blocks as Block[],
    );
  }

  journal(state, workId, options.statusAt ?? [completedAt]);

  return join(state.root, work);
}

/**
 * runs the doctor
 * @param args command-line arguments
 * @returns exit code, parsed findings when `--json` was passed, and raw output
 */
export function runDoctor(...args: readonly string[]): DoctorRun {
  const result = spawnSync(doctor, args, { encoding: "utf8" });
  const findings = args.includes("--json") && result.status !== 2
    ? (JSON.parse(result.stdout) as { findings: Finding[] }).findings
    : [];

  return {
    status: result.status ?? 1,
    findings,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/**
 * projects findings to their severity and check for order-free comparison
 * @param findings doctor findings
 * @returns `severity check` strings, sorted
 */
export function checks(findings: readonly Finding[]): string[] {
  return findings.map(({ severity, check }) => `${severity} ${check}`).sort();
}
