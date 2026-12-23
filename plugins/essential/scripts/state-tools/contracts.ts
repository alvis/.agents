/** wire contracts that never normalize values, because the guard signs the original arguments. An agent reads every example here, and the description of each input, named shape, and alternative: `definition.ts` prints them as the published tool definitions */
import { z } from "zod@4.6.7";
import { STATE_DOCUMENTS } from "../state-model.ts";
import { CalendarDate, REF, Revision, Severity, Timestamp, Uri } from "../state-model/scalars.ts";
import { CompletionAttributes, stream as model } from "../state-model/stream.ts";
import { publish } from "./definition.ts";
import { EVENT_TYPES } from "./intents.ts";
import { PLAN_PREVIEW_HINT, PLAN_SNAPSHOT, STREAM_ACTIONS } from "./stream.ts";
import { MAX_ITEMS } from "./batch.ts";
import { OP_LIMIT } from "./update.ts";

const text = (description: string, example?: string) =>
  z
    .string()
    .regex(/\S/)
    .meta({ description, ...(example && { examples: [example] }) });
const flag = (description: string) => z.boolean().describe(description).optional();
const list = (description: string, example: string) =>
  z
    .array(z.string().regex(/\S/))
    .nonempty()
    .meta({ description, examples: [[example]] });
const slug = z
  .string()
  .regex(REF.slug)
  .meta({ description: "Lowercase hyphenated slug", examples: ["billing"] });
const stream = z.string().regex(REF.slug).describe("Work ID, default the open stream").optional();
const ref = z
  .string()
  .regex(/^[\w-]+$/)
  .meta({ description: "Document node ref", examples: ["task-REL01"] });
const task = z
  .string()
  .regex(REF.task)
  .meta({ description: "Executable task ref", examples: ["task-REL01"] });
const summary = text("Outcome in one line");
const uri = Uri.meta({
  description: "Stream-relative proof path or HTTP(S) URL",
  examples: ["https://ci.example.org/1", "goal.mdcx#sc-1"],
});
const proof = z
  .strictObject({
    uri,
    summary: summary.optional(),
    revision: Revision.describe("Immutable Git, jj or numeric revision").optional(),
  });
const evidence = z
  .array(
    z.union([
      z
        .string()
        .regex(/^#?ev-[a-z0-9]+(?:-[a-z0-9]+)*$/)
        .meta({ description: "Evidence ref", examples: ["ev-tests"] }),
      proof,
    ]).meta({ term: "E", description: "A ref already held, or a new proof" }),
  )
  .nonempty();
const target = {
  doc: text(`Kind or path, default stream, which holds the tasks and evidence. Kinds: ${Object.keys(STATE_DOCUMENTS).join(", ")}`).optional(),
  slug: z.string().regex(REF.slug).describe("One file of a kind that has several").optional(),
};
const scope = { stream, ...target, agent: z.string().regex(REF.slug).describe("Agent whose memory it is").optional() };
const json = z.json();
const value = z.unknown().refine((item) => json.safeParse(item).success).describe("JSON attribute value");
const attrs = z.record(z.string(), value);
const newAttrs = attrs.meta({ notation: "{…}" });
const body = z
  .string()
  .describe("Markdown body")
  .optional();

/** the attributes of a new task, the node agents add most */
export const TASK_EXAMPLE = {
  summary: "Ship billing",
  owner: { role: "coding:tech-lead" },
  status: "planned",
  required: true,
  targets: ["src/billing.ts"],
  dependsOn: ["task-REL01"],
  acceptance: ["goal.mdcx#sc-1"],
};

const node = z
  .strictObject({ type: text("Node type", "state:task"), ref, attrs: newAttrs.optional(), body })
  .meta({ term: "N", description: `A task needs every one of attrs ${JSON.stringify(TASK_EXAMPLE).replaceAll(/"(\w+)":/g, "$1:")}; acceptance links criteria of the goal, or is []` });
const owner = text("Responsible agent").optional();
const rationale = text("Reason for the choice");
const decision = {
  decide: slug,
  status: z
    .enum(["proposed", "accepted", "rejected"])
    .describe("Decision disposition")
    .optional(),
};
const finding = z
  .strictObject({
    ref: ref.meta({ description: "Held finding to update", examples: ["finding-tests"] }).optional(),
    severity: Severity.describe("Priority P0 through P3").optional(),
    status: z
      .enum(["open", "deferred", "fixed", "acknowledged", "skipped"])
      .describe("Finding disposition")
      .optional(),
    summary: summary.optional(),
    location: text("File and line", "index.ts:1").optional(),
    evidence: z
      .array(proof)
      .describe("Fix proofs")
      .optional(),
    rationale: rationale.optional(),
    owner,
    recheck: text("Verification step").optional(),
    riskAcceptance: text("Risk approval").optional(),
  })
  .meta({ term: "F", description: "ref names a held finding to update. A new one needs severity, summary and status. fixed needs evidence. acknowledged and skipped need rationale, owner and recheck, and at P0 or P1 riskAcceptance, a link to the user's approval of the risk" });
const affected = {
  affects: list("Affected refs", "task-REL01").optional(),
  invalidates: list("Stale refs", "ev-tests").optional(),
  preserves: list("Retained refs", "ev-tests").optional(),
};
const ops = [
  z.strictObject({
    finish: task,
    evidence,
    summary,
    next: z
      .strictObject({ action: text("Override derived action").optional(), owner })
      .describe("Override next step")
      .optional(),
  }).describe("A leaf task is done"),
  z.strictObject({
    finish: task,
    proof: evidence.element,
  }).describe("The same, summary derived"),
  z.strictObject({ start: task }),
  z.strictObject({
    record: z.enum(EVENT_TYPES).describe("Journal event type"),
    subject: text("Event subject", "task-REL01"),
    summary,
    evidence: evidence.optional(),
  }).describe("Adds a journal event. finish, start, decide and review add their own"),
  z.strictObject({
    ...decision,
    headline: text("Decision title"),
    decision: text("Choice"),
    rationale,
    provenance: list("Approval or source references", "submission-1"),
    owner,
    alternatives: z.union([text("Other options"), list("Other options", "Keep the registry")]).optional(),
    tradeoffs: list("Costs", "Lock time").optional(),
    impact: text("Consequences").optional(),
    evidence: evidence.optional(),
    supersedes: slug.optional(),
    ...affected,
    effectiveFrom: CalendarDate.meta({ description: "Effective calendar date", examples: ["2026-12-17"] }).optional(),
  }),
  z.strictObject({
    decide: slug,
    status: z.literal("accepted"),
    ...affected,
  }).describe("Accepts a held proposal"),
  z.strictObject({
    decide: slug,
    status: z.literal("rejected"),
  }),
  z.strictObject({
    review: z
      .string()
      .refine((area) => REF.reviewArea.test(area.replace(":", "-")))
      .meta({ description: "Review area", examples: ["quality", "coding:security"] }),
    findings: z
      .array(finding)
      .nonempty(),
    round: z
      .int()
      .positive()
      .describe("Review round")
      .optional(),
    reviewer: z
      .strictObject({ identity: text("Reviewer", "coding:code-quality-critic"), authority: text("Reviewer role", "critic") })
      .optional(),
    tasks: z
      .array(task)
      .describe("Reviewed tasks")
      .optional(),
  }).describe("reviewer is needed for a new area"),
  z.strictObject({
    ...target,
    set: text("ref.attribute or @frontmatter", "task-REL01.status"),
    to: value.meta({ examples: ["working"] }),
    expect: value.meta({ description: "Value held now", examples: ["planned"] }).optional(),
  }).describe('or front matter "@nextAction", "@nextOwner". to null removes the attribute, expect is the value held now. blocked also needs task-REL01.unblock set, cancelled needs task-REL01.required set to false. Cancel a task, never remove it'),
  z.strictObject({
    ...target,
    replace: z.string().regex(/^[\w-]+(?:\.body)?$/).meta({ description: "Body ref", examples: ["task-REL01.body"] }),
    old: text("Unique substring"),
    new: z.string().describe("Replacement"),
  }),
  z
    .strictObject({ ...target, insert: node, before: ref.optional(), after: ref.optional() })
    .refine((o) => !!o.before !== !!o.after, "Choose before or after")
    .describe("Needs before or after, never both"),
  z.strictObject({ ...target, append: node, section: text("Heading", "Evidence").optional() }),
  z.strictObject({ ...target, remove: ref }),
  z.strictObject({
    ...target,
    create: text("New document kind", "change"),
    attrs: newAttrs,
    body,
    nodes: z
      .array(node)
      .describe("Initial nodes")
      .optional(),
  }),
] as const;

const terms = z
  .union([z.string(), z.array(z.string()).nonempty()])
  .describe("A term or a list, any of which matches");
const common = {
  stream,
  type: terms.describe("Node types").optional(),
  where: attrs.describe("Attribute filter: a value, a list for any of, or {not:value}").optional(),
  limit: z
    .int()
    .positive()
    .describe("Maximum hits")
    .optional(),
  cursor: text("Continuation from previous result", "10").optional(),
};
const label = text("Batch section title").optional();
const find = {
  ...common,
  text: terms.optional(),
  regex: flag("Use regular expressions"),
  caseSensitive: flag("Match case"),
  semantic: flag("Include meaning matches"),
  in: z
    .union([slug, z.literal("*")])
    .describe("stream (default), root, * for every live stream, or a Work ID")
    .optional(),
  archived: flag("Include archives"),
  kinds: list("Document kinds", "stream").optional(),
  phase: z
    .union([slug.meta({ examples: ["working"] }), z.strictObject({ not: slug.meta({ examples: ["completed"] }) })])
    .describe("Stream phase")
    .optional(),
  context: z
    .int()
    .nonnegative()
    .describe("Adjacent nodes")
    .optional(),
  refersTo: terms.describe("Refs whose citing nodes to trace").optional(),
  depth: z
    .int()
    .positive()
    .describe("Citation hops")
    .optional(),
  count: flag("Return count only"),
};
export const findSchema = z.strictObject({
  ...find,
  searches: z
    .array(z.strictObject({ ...find, label }))
    .min(1)
    .max(MAX_ITEMS)
    .meta({ description: `Batch, at most ${MAX_ITEMS}`, notation: "[{any field above, label?}]" })
    .optional(),
});
const span = z
  .strictObject({ from: ref, to: ref.meta({ examples: ["task-REL04"] }) });
const section = z.union([z.string(), z.strictObject({ path: list("Heading path", "Plan") })]);
const fields = list("Fields to display", "status");
const time = Timestamp.meta({ examples: ["2026-12-17T15:56:00Z"] });
const boundary = z
  .union([time, z.string().regex(/^(?!\d{4}-\d{2}-\d{2}$)[\w-]+$/)])
  .meta({ description: "UTC instant or node ref", examples: ["2026-12-17T15:56:00Z", "event-1-1"] })
  .optional();
const neighbor = z.literal(true).describe("Include these neighbors").optional();
const extra = z.enum(["plan", "cites", "events", "all"]);
const read = {
  ...common,
  ...scope,
  view: z
    .enum(["brief", "runnable", "outline", "task"])
    .meta({ description: "brief is the entry read of a stream, runnable the tasks ready to start, outline the headings, task the task of ref with its context" })
    .optional(),
  ref: z
    .union([ref, z.array(ref).nonempty(), span])
    .describe("Node selection")
    .optional(),
  span: span.describe("Inclusive sibling range").optional(),
  fields: z
    .union([fields, z.record(z.string(), fields)])
    .meta({ description: "Attributes to show, or by node type", notation: '["status"] | {task:["status"]}' })
    .optional(),
  section: z
    .union([section, z.array(section)])
    .meta({ description: "Headings", notation: '"Tasks" | {path:["Plan", "Tasks"]} | a list of either' })
    .optional(),
  row: terms.describe("Table rows by first cell").optional(),
  around: z
    .strictObject({ parent: neighbor, children: neighbor, cites: neighbor, citedBy: neighbor, journal: neighbor })
    .describe("Neighbors of ref")
    .optional(),
  since: boundary,
  until: boundary,
  tail: z
    .int()
    .positive()
    .describe("Last N nodes")
    .optional(),
  full: flag("Show all fields"),
  include: z
    .union([extra, z.array(extra).nonempty()])
    .meta({ description: "Added to view task, one or a list", notation: `"${extra.options.join("|")}"` })
    .optional(),
};
const items = z
  .array(
    z.union([
      z.strictObject({ ...read, label }),
      z.strictObject({ find: z.strictObject(find).describe("Search alongside reads"), label }),
    ]),
  )
  .min(1)
  .max(MAX_ITEMS)
  .meta({ description: `Batch, at most ${MAX_ITEMS}`, notation: '[{any field above, label?} | {find:{text:"billing", or other state_find fields}, label?}]' })
  .optional();
export const readSchema = z.strictObject({ ...read, items });
export const updateSchema = z
  .strictObject({
    ...scope,
    idempotencyKey: z
      .uuid()
      .describe("Fresh UUID, needed with an explicit stream by finish, start, record, decide, review, append and insert. Omit it for agent memory and with dryRun. Resend an unanswered call unchanged")
      .optional(),
    replay: z
      .uuid()
      .describe("Request UUID, beside stream only, to look up its outcome")
      .optional(),
    dryRun: flag("Preview without lease"),
    ops: z
      .array(z.union(ops))
      .min(1)
      .max(OP_LIMIT)
      .describe(`At most ${OP_LIMIT}, applied in order, all or none. set, replace, insert, append, remove and create also take doc and slug`)
      .optional(),
    read: items.unwrap().meta({ description: `Answered after the write, at most ${MAX_ITEMS}`, notation: '[{view:"runnable"} or another state_read item]' }).optional(),
  })
  .refine(
    (input) => (input.replay ? !!input.stream && Object.keys(input).length === 2 : !!input.ops),
    "Supply ops or only stream and replay",
  );

const textOrPath = z.string();
const plan = textOrPath.describe("check-plan: text or stream-relative snapshot. approve-plan: text or absolute path, required");
const completion = CompletionAttributes.options[0].shape;
const submission = model.nodes["state:submission"].attributes;
const allowed: Record<(typeof STREAM_ACTIONS)[number], string[]> = {
  open: ["takeover"],
  resume: ["takeover"],
  status: [],
  check: ["scope"],
  archive: [],
  "approve-plan": ["plan", "source", "repaired"],
  "check-plan": ["plan"],
  lease: ["op", "takeover"],
  checkpoint: ["op", "reason", "eventId", "generation", "files"],
  handover: ["summary", "next", "skip"],
  submit: ["summary", "next", "ops", "submission", "blockedOn"],
  complete: [
    "summary",
    "next",
    "ops",
    "submission",
    "blockedOn",
    "landing",
    "promotion",
    "pullRequests",
    "outlives",
    "decisionDispositions",
    "completedAt",
  ],
  reopen: ["summary", "next"],
  publish: ["retrospective"],
  park: ["reason", "retrospective"],
  unpark: [],
};

/**
 * describes an input by the actions that take it, so a call that sends it elsewhere is not tried first
 * @param name the input
 * @param description what it holds
 * @returns the published description
 */
function taken(name: string, description: string): string {
  const actions = STREAM_ACTIONS.filter((action) => allowed[action].includes(name));

  return `${actions.join(", ")}: ${description}`;
}

export const streamSchema = z
  .strictObject({
    action: z.enum(STREAM_ACTIONS),
    stream,
    op: z
      .enum(["ensure", "renew", "release", "track", "dirty", "complete"])
      .describe("lease: ensure, renew, release. checkpoint: track, dirty, complete")
      .optional(),
    scope: z.enum(["work", "state"]).describe(taken("scope", "default work")).optional(),
    reason: text(taken("reason", "why, needed by dirty and park")).optional(),
    eventId: text("dirty: deduplication key", "sync-1").optional(),
    generation: z
      .int()
      .nonnegative()
      .describe("checkpoint complete: the generation acknowledged")
      .optional(),
    files: list("checkpoint complete: more reconciled files", "goal.mdcx").optional(),
    plan: plan.optional(),
    repaired: plan.describe(taken("repaired", "plan with only its format repaired")).optional(),
    retrospective: textOrPath.describe(taken("retrospective", "text or absolute path, required")).optional(),
    source: text(taken("source", "the id the approval hook announced, required"), "submission-1").optional(),
    summary: text(taken("summary", "what happened, required")).optional(),
    next: text(taken("next", "next action, up to 200 characters")).max(200).optional(),
    skip: z
      .array(z.enum(["journal", "overview", "checkpoint"]))
      .describe(taken("skip", "steps already landed"))
      .optional(),
    takeover: flag(taken("takeover", "take an expired lease, only when the user asked")),
    blockedOn: text(taken("blockedOn", "the wait or blocker that remains")).optional(),
    ops: updateSchema.shape.ops.unwrap().meta({ description: taken("ops", "applied first, in the same write"), notation: "[as in state_update]" }).optional(),
    submission: submission.describe(taken("submission", "required, by complete only when never submitted")).optional(),
    landing: completion.landing.meta({ description: taken("landing", "evidence links, required"), examples: [["state/001-evidence.mdcx#ev-tests"]] }).optional(),
    promotion: completion.promotion.describe(taken("promotion", "required")).optional(),
    pullRequests: submission.options[0].shape.pullRequests
      .meta({
        description: taken("pullRequests", "each submitted one, now merged"),
        notation: "[as in submission]",
      })
      .optional(),
    outlives: completion.outlives.describe(taken("outlives", "what outlives the stream")).optional(),
    decisionDispositions: completion.decisionDispositions.describe(taken("decisionDispositions", "where each decision now lives")).optional(),
    completedAt: time.describe(taken("completedAt", "UTC instant, default now")).optional(),
  });

/** Whether a text-or-path field holds multiline text or an absolute path. */
function isTextOrPath(value: string): boolean {
  return value.trim().includes("\n") || value.trim().startsWith("/");
}

/** Validate cross-field rules after caller matching without normalizing signed values. */
export function invalidAction(input: z.infer<typeof streamSchema>): string | undefined {
  const { action, op } = input;
  const keys = allowed[action];
  const extra = Object.keys(input).find((key) => key !== "action" && key !== "stream" && !keys.includes(key));
  if (extra) return action + " does not accept " + extra;
  if (keys.includes("summary") && !input.summary) return action + " needs summary";
  if (
    action === "lease" &&
    (!["ensure", "release", "renew"].includes(op ?? "ensure") || (input.takeover !== undefined && (op ?? "ensure") !== "ensure"))
  )
    return "lease takes ensure, renew or release. Only ensure accepts takeover";
  if (action === "checkpoint") {
    if (!op || !["track", "dirty", "complete"].includes(op)) return "checkpoint needs track, dirty or complete";
    if (op === "dirty" && !input.reason) return "dirty needs reason";
    if (op !== "dirty" && (input.reason || input.eventId)) return "reason and eventId require dirty";
    if (op !== "complete" && (input.generation !== undefined || input.files)) return "generation and files require complete";
  }
  if (action === "approve-plan" && (!input.plan || !input.source)) return "approve-plan needs plan and source";
  if (action === "approve-plan" && [input.plan, input.repaired].some(value => value !== undefined && !isTextOrPath(value)))
    return "approve-plan needs multiline text or an absolute approval path";
  if (action === "check" && input.scope === "state" && input.stream !== undefined) return "check scope state takes no stream";
  if ((action === "publish" || action === "park") && !input.retrospective) return action + " needs retrospective";
  if ((action === "publish" || action === "park") && input.retrospective && !isTextOrPath(input.retrospective)) return action + " needs multiline text or an absolute retrospective path";
  if (action === "park" && !input.reason) return "park needs reason";
  if (action === "unpark" && !input.stream) return "unpark needs stream";
  if (action === "check-plan" && !input.plan?.trim().includes("\n") && !PLAN_SNAPSHOT.test(input.plan ?? "")) return PLAN_PREVIEW_HINT;
  if (action === "submit" && !submission.safeParse(input.submission).success) return "submit needs a valid submission";
  if (action === "complete") {
    for (const key of ["landing", "promotion", "outlives", "decisionDispositions"] as const) {
      if (!completion[key].safeParse(input[key] ?? (key === "outlives" || key === "decisionDispositions" ? [] : undefined)).success)
        return "complete needs valid " + key;
    }
  }
}

/** nested fields accepted but not published: the tools fill in `hash`, only a migrated document holds an `origin`, and the description of `ops` names `doc` and `slug` once for every operation that takes them */
const UNPUBLISHED = new Set(["hash", "origin", "doc", "slug"]);

/**
 * publishes a contract as its short definition, and validates the original input in full without applying model transforms to signed arguments
 * @param schema the contract of one tool's input
 * @returns the schema the server registers
 */
export function wire<T extends z.ZodType>(schema: T) {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        ...standard.jsonSchema,
        input: () => publish(schema, UNPUBLISHED),
      },
      validate(data: unknown) {
        const result = schema.safeParse(data);
        if (result.success) return { value: data as z.output<T> };
        const judged = new Set<number>();
        return {
          issues: result.error.issues.flatMap((issue) => {
            const [field, index] = issue.path;
            if (field !== "ops" || typeof index !== "number") return [issue];
            if (judged.has(index)) return [];
            judged.add(index);
            // Zod may blame an op form the agent did not write, so the form it did write is judged on its own
            const found = intended((data as { ops: unknown[] }).ops[index]);
            return found?.map(({ path, message }) => ({ path: [field, index, ...path], message })) ?? [issue];
          }),
        };
      },
    },
  };
}

const opNames = new Set(["finish", "start", "decide", "record", "review", "set", "replace", "insert", "append", "remove", "create"]);

/**
 * judges an op against the one form its keys show the agent meant
 * @param item the op as sent
 * @returns everything wrong with it, or undefined when its keys name no op
 */
function intended(item: unknown): readonly z.core.$ZodIssue[] | undefined {
  if (!item || typeof item !== "object") return undefined;
  const form = ops.find(({ shape }) => {
    if ("finish" in item && "proof" in item) return "proof" in shape;
    if ("decide" in item && "decide" in shape && "status" in item && !("headline" in item || "decision" in item || "provenance" in item || "rationale" in item))
      return shape.status instanceof z.ZodLiteral && shape.status.value === item.status;
    return Object.keys(shape).some((key) => key in item && opNames.has(key));
  });
  return form?.safeParse(item).error?.issues;
}
