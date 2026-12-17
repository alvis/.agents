/** Wire contracts never normalize values. The guard signs the original arguments. */
import { z } from "zod@4.6.7";
import { CalendarDate, REF, Revision, Severity, Timestamp, Uri } from "../state-model/scalars.ts";
import { CompletionAttributes, stream as model } from "../state-model/stream.ts";
import { EVENT_TYPES } from "./intents.ts";
import { PLAN_PREVIEW_HINT, PLAN_SNAPSHOT, STREAM_ACTIONS } from "./stream.ts";
import { MAX_ITEMS } from "./batch.ts";

const text = (description: string, example: string) =>
  z
    .string()
    .regex(/\S/)
    .meta({ description, examples: [example] });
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
const stream = slug.meta({ description: "Work ID, defaults to open stream", examples: ["atlas-billing"] }).optional();
const ref = z
  .string()
  .regex(/^[\w-]+$/)
  .meta({ description: "Document node ref", examples: ["task-REL01"] });
const task = z
  .string()
  .regex(REF.task)
  .meta({ description: "Executable task ref", examples: ["task-REL01"] });
const summary = text("Outcome in one line", "Tests passed");
const uri = Uri.meta({
  description: "Stream-relative proof path or HTTP(S) URL",
  examples: ["goal.mdcx#sc-1", "https://ci.example.org/1"],
});
const proof = z
  .strictObject({
    uri,
    summary: summary.optional(),
    revision: Revision.meta({ description: "Immutable Git, jj or numeric revision", examples: ["de45d685", 7] }).optional(),
  })
  .meta({ description: "New proof", examples: [{ uri: "goal.mdcx#sc-1" }] });
const evidence = z
  .array(
    z.union([
      z
        .string()
        .regex(/^#?ev-[a-z0-9]+(?:-[a-z0-9]+)*$/)
        .meta({ description: "Evidence ref", examples: ["ev-tests", "#ev-tests"] }),
      proof,
    ]),
  )
  .nonempty()
  .meta({ description: "Existing evidence refs or new proofs", examples: [["ev-tests"], [{ uri: "goal.mdcx#sc-1" }]] });
const target = { doc: text("Document kind or relative path", "stream").optional(), slug: slug.optional() };
const scope = { stream, ...target, agent: slug.describe("Agent memory slug").optional() };
const json = z.json();
const value = z.unknown().refine((item) => json.safeParse(item).success).meta({ description: "JSON attribute value", examples: ["working"] });
const attrs = z.record(z.string(), value).meta({ description: "Node attributes", examples: [{ status: "working" }] });
const body = z
  .string()
  .meta({ description: "Markdown body", examples: ["# Discovery"] })
  .optional();
const node = z
  .strictObject({ type: text("Node type", "state:task"), ref, attrs: attrs.optional(), body })
  .meta({ description: "New state node", examples: [{ type: "state:task", ref: "task-REL01" }] });
const owner = text("Responsible agent", "generalist-engineer").optional();
const rationale = text("Reason for the choice", "Reduces retries");
const decision = {
  decide: slug,
  status: z
    .enum(["proposed", "accepted", "rejected"])
    .meta({ description: "Decision disposition", examples: ["accepted"] })
    .optional(),
};
const finding = z
  .strictObject({
    ref: ref.optional(),
    severity: Severity.meta({ description: "Priority P0 through P3", examples: ["P2"] }).optional(),
    status: z
      .enum(["open", "deferred", "fixed", "acknowledged", "skipped"])
      .meta({ description: "Finding disposition", examples: ["fixed"] })
      .optional(),
    summary: summary.optional(),
    location: text("File and line", "index.ts:1").optional(),
    evidence: z
      .array(proof)
      .meta({ description: "Fix proofs", examples: [[{ uri: "goal.mdcx#sc-1" }]] })
      .optional(),
    rationale: rationale.optional(),
    owner,
    recheck: text("Verification step", "Run tests").optional(),
    riskAcceptance: text("Risk approval", "Owner signoff").optional(),
  })
  .describe("New finding or update by ref");
const ops = [
  z.strictObject({
    finish: task,
    evidence,
    summary,
    next: z
      .strictObject({ action: text("Override derived action", "Run tests").optional(), owner })
      .meta({ description: "Override next step", examples: [{ action: "Run tests" }] })
      .optional(),
  }),
  z.strictObject({ start: task }),
  z.strictObject({
    record: z.enum(EVENT_TYPES).meta({ description: "Journal event type", examples: ["sync"] }),
    subject: text("Event subject", "task-REL01"),
    summary,
    evidence: evidence.optional(),
  }),
  z.strictObject({
    ...decision,
    headline: text("Decision title", "Use transactions"),
    decision: text("Choice", "Commit together"),
    rationale,
    provenance: list("Approval or source references", "submission-1"),
    owner,
    alternatives: text("Other options", "Separate writes").optional(),
    tradeoffs: list("Costs", "Lock time").optional(),
    impact: text("Consequences", "Fewer retries").optional(),
    evidence: evidence.optional(),
    supersedes: slug.optional(),
    affects: list("Affected refs", "task-REL01").optional(),
    invalidates: list("Stale refs", "ev-tests").optional(),
    preserves: list("Retained refs", "ev-tests").optional(),
    effectiveFrom: CalendarDate.meta({ description: "Effective calendar date", examples: ["2026-12-17"] }).optional(),
  }),
  z.strictObject({
    decide: slug,
    status: z.literal("accepted").meta({ description: "Accept existing proposal", examples: ["accepted"] }),
    affects: list("Affected refs", "task-REL01").optional(),
    invalidates: list("Stale refs", "ev-tests").optional(),
    preserves: list("Retained refs", "ev-tests").optional(),
  }),
  z.strictObject({
    decide: slug,
    status: z.literal("rejected").meta({ description: "Reject existing proposal", examples: ["rejected"] }),
  }),
  z.strictObject({
    review: z
      .string()
      .refine((area) => REF.reviewArea.test(area.replace(":", "-")))
      .meta({ description: "Review area", examples: ["quality", "coding:security"] }),
    findings: z
      .array(finding)
      .nonempty()
      .meta({
        description: "Findings in this area",
        examples: [[{ summary: "Missing verification", severity: "P2", status: "open" }]],
      }),
    round: z
      .int()
      .positive()
      .meta({ description: "Review round", examples: [1] })
      .optional(),
    reviewer: z
      .strictObject({ identity: text("Reviewer", "Eli"), authority: text("Reviewer role", "critic") })
      .meta({ description: "Required for first review", examples: [{ identity: "Eli", authority: "critic" }] })
      .optional(),
    tasks: z
      .array(task)
      .meta({ description: "Reviewed tasks", examples: [["task-REL01"]] })
      .optional(),
  }),
  z.strictObject({
    ...target,
    set: text("ref.attribute or @frontmatter", "@nextOwner"),
    to: value,
    expect: value.meta({ description: "Optimistic precondition", examples: ["planned"] }).optional(),
  }),
  z.strictObject({
    ...target,
    replace: ref.or(z.string().regex(/^[\w-]+\.body$/)).meta({ description: "Body ref", examples: ["task-REL01.body"] }),
    old: text("Unique substring", "Pending"),
    new: z.string().meta({ description: "Replacement", examples: ["Verified"] }),
  }),
  z
    .strictObject({ ...target, insert: node, before: ref.optional(), after: ref.optional() })
    .refine((o) => !!o.before !== !!o.after, "Choose before or after"),
  z.strictObject({ ...target, append: node, section: text("Heading", "Evidence").optional() }),
  z.strictObject({ ...target, remove: ref }),
  z.strictObject({
    ...target,
    create: text("New document kind", "discovery"),
    attrs,
    body,
    nodes: z
      .array(node)
      .meta({ description: "Initial nodes", examples: [[{ type: "note", ref: "note-tests" }]] })
      .optional(),
  }),
] as const;

const terms = z
  .union([z.string(), z.array(z.string()).nonempty()])
  .meta({ description: "One or several terms", examples: ["billing", ["billing", "tax"]] });
const common = {
  stream,
  type: terms.describe("Node types").optional(),
  where: attrs.meta({ description: "Equality, any-of or negation", examples: [{ status: { not: "done" } }] }).optional(),
  limit: z
    .int()
    .positive()
    .meta({ description: "Maximum hits", examples: [5] })
    .optional(),
  cursor: text("Continuation from previous result", "10").optional(),
};
const label = text("Batch section title", "Tasks").optional();
const find = {
  ...common,
  text: terms.optional(),
  regex: flag("Use regular expressions"),
  caseSensitive: flag("Match case"),
  semantic: flag("Include meaning matches"),
  in: z
    .union([slug, z.literal("*")])
    .meta({ description: "Search scope", examples: ["stream", "root", "*", "atlas-billing"] })
    .optional(),
  archived: flag("Include archives"),
  kinds: list("Document kinds", "stream").optional(),
  phase: z
    .union([slug, z.strictObject({ not: slug })])
    .meta({ description: "Include or exclude phase", examples: [{ not: "completed" }] })
    .optional(),
  context: z
    .int()
    .nonnegative()
    .meta({ description: "Adjacent nodes", examples: [1] })
    .optional(),
  refersTo: terms.describe("Trace citations").optional(),
  depth: z
    .int()
    .positive()
    .meta({ description: "Citation hops", examples: [2] })
    .optional(),
  count: flag("Return count only"),
};
export const findSchema = z.strictObject({
  ...find,
  searches: z
    .array(z.strictObject({ ...find, label }))
    .min(1)
    .max(MAX_ITEMS)
    .meta({ description: "Batch searches", examples: [[{ text: "billing" }]] })
    .optional(),
});
const span = z
  .strictObject({ from: ref, to: ref })
  .meta({ description: "Inclusive sibling range", examples: [{ from: "task-REL01", to: "task-REL02" }] });
const section = z.union([z.string(), z.strictObject({ path: list("Heading path", "Plan") })]);
const fields = list("Fields to display", "status");
const time = Timestamp.meta({ description: "UTC instant ending in Z", examples: ["2026-12-17T15:56:00Z"] });
const boundary = z
  .union([time, z.string().regex(/^(?!\d{4}-\d{2}-\d{2}$)[\w-]+$/)])
  .meta({ description: "UTC instant or node ref", examples: ["2026-12-17T15:56:00Z"] })
  .optional();
const neighbor = z.literal(true).describe("Include these neighbors").optional();
const extra = z.enum(["plan", "cites", "events", "all"]);
const read = {
  ...common,
  ...scope,
  view: z
    .enum(["brief", "runnable", "outline", "task"])
    .meta({ description: "Compact preset", examples: ["brief"] })
    .optional(),
  ref: z
    .union([ref, z.array(ref).nonempty(), span])
    .meta({ description: "Node selection", examples: [["task-REL01", "task-REL02"]] })
    .optional(),
  span: span.optional(),
  fields: z
    .union([fields, z.record(z.string(), fields)])
    .meta({ description: "Fields globally or by type", examples: [{ task: ["status"] }] })
    .optional(),
  section: z
    .union([section, z.array(section)])
    .meta({ description: "Heading names or paths", examples: [{ path: ["Plan", "Tasks"] }] })
    .optional(),
  row: terms.describe("First table cells").optional(),
  around: z
    .strictObject({ parent: neighbor, children: neighbor, cites: neighbor, citedBy: neighbor, journal: neighbor })
    .meta({ description: "Neighbors of ref", examples: [{ parent: true }] })
    .optional(),
  since: boundary,
  until: boundary,
  tail: z
    .int()
    .positive()
    .meta({ description: "Last N nodes", examples: [3] })
    .optional(),
  full: flag("Show all fields"),
  include: z
    .union([extra, z.array(extra).nonempty()])
    .meta({ description: "Task extras", examples: ["all", ["plan", "events"]] })
    .optional(),
};
const items = z
  .array(
    z.union([
      z.strictObject({ ...read, label }),
      z.strictObject({ find: z.strictObject(find).meta({ description: "Search alongside reads", examples: [{ text: "billing" }] }), label }),
    ]),
  )
  .min(1)
  .max(MAX_ITEMS)
  .meta({ description: "Reads or searches", examples: [[{ view: "runnable" }]] })
  .optional();
export const readSchema = z.strictObject({ ...read, items });
export const updateSchema = z
  .strictObject({
    ...scope,
    idempotencyKey: z.uuid().meta({
      description: "Fresh UUID for intents and appends. Retry identical arguments with this key",
      examples: ["6a7ea0d6-4015-4abe-a3fc-30bf94cdd0f7"],
    }).optional(),
    replay: z
      .uuid()
      .meta({ description: "Resume a server-issued request with stream alone", examples: ["6a7ea0d6-4015-4abe-a3fc-30bf94cdd0f7"] })
      .optional(),
    dryRun: flag("Preview without lease"),
    ops: z
      .array(z.union(ops))
      .min(1)
      .max(100)
      .meta({
        description: "Ordered atomic operations",
        examples: [
          [{ set: "@nextOwner", to: "tech-lead" }],
          [{ decide: "billing", status: "accepted" }],
          [{ review: "quality", findings: [{ ref: "finding-tests", status: "deferred" }] }],
          [{ finish: "task-REL01", summary: "Tests passed", evidence: ["ev-tests"] }],
          [{ start: "task-REL01" }],
          [{ record: "sync", subject: "release", summary: "Updated" }],
        ],
      })
      .optional(),
    read: items,
  })
  .refine(
    (input) => (input.replay ? !!input.stream && Object.keys(input).length === 2 : !!input.ops),
    "Supply ops or only stream and replay",
  );

const plan = z
  .string()
  .meta({ description: "Multiline text, stream-relative snapshot for check-plan, or absolute path for approve-plan", examples: ["/tmp/approved.md", "# Goal\nShip billing"] });
const completion = CompletionAttributes.options[0].shape;
const submission = model.nodes["state:submission"].attributes;
const allowed: Record<(typeof STREAM_ACTIONS)[number], string[]> = {
  open: ["takeover"],
  resume: ["takeover"],
  status: [],
  check: [],
  archive: [],
  "approve-plan": ["plan", "source", "repaired"],
  "check-plan": ["plan"],
  lease: ["op", "takeover"],
  checkpoint: ["op", "reason", "eventId", "generation", "files"],
  handover: ["summary", "next", "skip"],
  submit: ["summary", "next", "submission", "blockedOn"],
  complete: [
    "summary",
    "next",
    "blockedOn",
    "landing",
    "promotion",
    "pullRequests",
    "outlives",
    "decisionDispositions",
    "completedAt",
  ],
  reopen: ["summary", "next"],
};
export const streamSchema = z
  .strictObject({
    action: z.enum(STREAM_ACTIONS).meta({ description: "Lifecycle action", examples: ["status"] }),
    stream,
    op: z
      .enum(["ensure", "renew", "release", "track", "dirty", "complete"])
      .meta({ description: "Lease or checkpoint operation", examples: ["ensure"] })
      .optional(),
    reason: text("Dirty checkpoint reason", "Tasks changed").optional(),
    eventId: text("Deduplication key", "sync-1").optional(),
    generation: z
      .int()
      .nonnegative()
      .meta({ description: "Checkpoint generation", examples: [1] })
      .optional(),
    files: list("Work-relative files", "goal.mdcx").optional(),
    plan: plan.optional(),
    repaired: plan.describe("Format-only repair").optional(),
    source: text("Approval hook identity", "submission-1").optional(),
    summary: summary.optional(),
    next: text("Next action", "Run tests").max(200).optional(),
    skip: z
      .array(z.enum(["journal", "overview", "checkpoint"]))
      .meta({ description: "Completed handover steps", examples: [["journal"]] })
      .optional(),
    takeover: flag("Explicit expired lease takeover only"),
    blockedOn: text("Unresolved blocker", "Awaiting merge").optional(),
    submission: submission
      .meta({
        description: "Coding pull requests or non-coding deliverables and accepter",
        examples: [
          {
            delivery: "non-coding",
            deliverables: [{ title: "Report", locator: { uri: "report.md" }, reviewed: true }],
            accepter: "Owner",
          },
        ],
      })
      .optional(),
    landing: completion.landing.meta({ description: "Landing evidence links", examples: [["#ev-tests"]] }).optional(),
    promotion: completion.promotion
      .meta({ description: "Promotion paths or not-required proof", examples: [{ mode: "not-required", evidence: "#ev-tests" }] })
      .optional(),
    pullRequests: submission.options[0].shape.pullRequests
      .meta({
        description: "Merged pull request updates",
        examples: [
          [
            {
              number: 1,
              url: "https://github.com/org/project/pull/1",
              repository: "org/project",
              head: "release",
              status: "merged",
              mergedRevision: "de45d685",
            },
          ],
        ],
      })
      .optional(),
    outlives: completion.outlives
      .meta({
        description: "Durable items with owner and carrier",
        examples: [[{ summary: "Follow up", owner: "Owner", carrier: { uri: "report.md" } }]],
      })
      .optional(),
    decisionDispositions: completion.decisionDispositions
      .meta({
        description: "Decision carriers",
        examples: [[{ decision: "decisions/billing.mdcx", kind: "adr", carrier: { uri: "adr.md" } }]],
      })
      .optional(),
    completedAt: time.optional(),
  })
  .meta({
    examples: [
      { action: "lease", op: "ensure" },
      { action: "lease", op: "ensure", takeover: true },
      { action: "approve-plan", plan: "/tmp/approved.md", source: "submission-1" },
    ],
  });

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
  if (action === "approve-plan" && [input.plan, input.repaired].some(value => value !== undefined && !value.trim().includes("\n") && !value.trim().startsWith("/")))
    return "approve-plan needs multiline text or an absolute approval path";
  if (action === "check-plan" && !input.plan?.trim().includes("\n") && !PLAN_SNAPSHOT.test(input.plan ?? "")) return PLAN_PREVIEW_HINT;
  if (action === "submit" && !submission.safeParse(input.submission).success) return "submit needs a valid submission";
  if (action === "complete") {
    for (const key of ["landing", "promotion", "outlives", "decisionDispositions"] as const) {
      if (!completion[key].safeParse(input[key] ?? (key === "outlives" || key === "decisionDispositions" ? [] : undefined)).success)
        return "complete needs valid " + key;
    }
  }
}

/** Eliminate Zod's optional wrappers. Keep a local definition only when sharing saves bytes. */
function compact(schema: z.core.JSONSchema.BaseSchema) {
  const { $defs = {}, ...root } = schema;
  const counts = new Map<string, number>();
  JSON.stringify(schema, (key, value) => {
    if (key === "$ref") counts.set(value, (counts.get(value) ?? 0) + 1);
    return value;
  });
  const names = new Map<string, string>();
  const shared: Record<string, unknown> = {};
  function expand(value: unknown, field: string): unknown {
    if (Array.isArray(value)) return value.map((item) => expand(item, field));
    if (!value || typeof value !== "object") return value;
    const { $ref, ...rest } = value as Record<string, unknown>;
    if (typeof $ref === "string") {
      const definition = $defs[$ref.split("/").at(-1)!];
      if (!definition || typeof definition !== "object") throw new Error("Missing schema " + $ref);
      const known = names.get($ref);
      if (known) return { $ref: "#/$defs/" + known, ...rest };
      const resolved = expand(definition, field) as Record<string, unknown>;
      const count = counts.get($ref) ?? 1;
      const base = field.replace(/[^a-zA-Z0-9]/g, "") || "value";
      let name = base;
      for (let i = 2; name in shared; i++) name = base + i;
      const link = { $ref: "#/$defs/" + name };
      const bytes = (item: unknown) => Buffer.byteLength(JSON.stringify(item));
      if (count * (bytes(resolved) - bytes(link)) <= bytes({ [name]: resolved })) return { ...resolved, ...rest };
      names.set($ref, name);
      shared[name] = resolved;
      return { ...link, ...rest };
    }
    return Object.fromEntries(Object.entries(rest).map(([key, item]) => [key, expand(item,
      ["items", "anyOf", "oneOf", "additionalProperties"].includes(key) ? field : key)]));
  }
  const result = expand(root, "input") as z.core.JSONSchema.BaseSchema;
  return Object.keys(shared).length ? { ...result, $defs: shared } : result;
}

/** Share repeated field definitions on the wire. Validate the original input without applying model transforms to signed arguments. */
export function wire<T extends z.ZodType>(schema: T) {
  const standard = schema["~standard"];
  return {
    "~standard": {
      ...standard,
      jsonSchema: {
        ...standard.jsonSchema,
        input: () =>
          compact(z.toJSONSchema(schema, {
            io: "input",
            reused: "ref",
            override({ jsonSchema, zodSchema }) {
              if (schema !== (streamSchema as z.ZodType) || !(zodSchema instanceof z.ZodObject) || "action" in zodSchema.shape) return;
              for (const [name, field] of Object.entries(jsonSchema.properties ?? {})) {
                if (typeof field !== "object" || !modelFields[name]) continue;
                const member = zodSchema.shape[name];
                const sample = member instanceof z.ZodLiteral ? member.value : modelExamples[name];
                const examples = sample !== undefined && member.safeParse(sample).success ? [sample] : [];
                jsonSchema.properties![name] = { ...field, description: modelFields[name], examples };
              }
            },
          })),
      },
      validate(data: unknown) {
        const result = schema.safeParse(data);
        if (result.success) return { value: data as z.output<T> };
        return {
          issues: result.error.issues.map((issue) => {
            const [field, index] = issue.path;
            if (field !== "ops" || typeof index !== "number" || issue.code !== "invalid_union") return issue;
            const item = (data as { ops: unknown[] }).ops[index];
            if (!item || typeof item !== "object") return issue;
            const branch = ops.findIndex(({ shape }) => {
              if ("decide" in item && "decide" in shape && "status" in item && !("headline" in item || "decision" in item || "provenance" in item || "rationale" in item))
                return shape.status instanceof z.ZodLiteral && shape.status.value === item.status;
              return Object.keys(shape).some((key) => key in item && opNames.has(key));
            });
            const detail = issue.errors[branch]?.[0];
            return detail ? { path: [...issue.path, ...detail.path], message: detail.message } : issue;
          }),
        };
      },
    },
  };
}

/** Describe nested state-model fields without changing the persisted document codec. */
const modelFields: Record<string, string> = {
  origin: "Migration provenance",
  delivery: "Coding or non-coding submission",
  pullRequests: "Submitted pull requests",
  source: "Original document locator",
  migratedAt: "Migration time in UTC",
  line: "Original line number",
  legacyId: "Original identifier",
  legacyPosition: "Original ordinal",
  original: "Source attributes before migration",
  uri: "Relative path or HTTP(S) URL",
  revision: "Immutable Git, jj or numeric revision",
  hash: "Content receipt digest",
  number: "Pull request number",
  url: "Pull request URL",
  repository: "Repository owner/name",
  head: "Source branch",
  status: "Pull request state",
  mergedRevision: "Landed revision",
  deliverables: "Items submitted for acceptance",
  accepter: "Person accepting delivery",
  title: "Deliverable name",
  locator: "Deliverable location",
  reviewed: "Review completed",
  mode: "Promotion disposition",
  paths: "Promoted artifacts",
  evidence: "Evidence link for waived promotion",
  summary: "Durable item",
  owner: "Responsible party",
  carrier: "Durable record location",
  decision: "Decision document link",
  kind: "Disposition category",
};

const modelExamples: Record<string, unknown> = {
  origin: { line: 1 }, source: { uri: "legacy.md" }, migratedAt: "2026-12-17T15:56:00Z",
  line: 1, legacyId: "task-REL", legacyPosition: 1, original: { phase: "working" },
  uri: "report.md", revision: "de45d685", hash: "file:sha256:" + "a".repeat(64),
  number: 1, url: "https://github.com/org/project/pull/1", repository: "org/project", head: "release",
  status: "open", mergedRevision: "de45d685",
  pullRequests: [{ number: 1, url: "https://github.com/org/project/pull/1", repository: "org/project", head: "release", status: "open" }],
  deliverables: [{ title: "Report", locator: { uri: "report.md" }, reviewed: true }],
  accepter: "Owner", title: "Report", locator: { uri: "report.md" }, reviewed: true,
  paths: [{ uri: "report.md" }], evidence: "#ev-tests", summary: "Follow up", owner: "Owner",
  carrier: { uri: "adr.md" }, decision: "decisions/billing.mdcx", kind: "adr",
};

const opNames = new Set(["finish", "start", "decide", "record", "review", "set", "replace", "insert", "append", "remove", "create"]);
