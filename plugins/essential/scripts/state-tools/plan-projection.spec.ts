import { describe, expect, it } from "vitest";

import { charter, plan as remainderOf, stream } from "../save-approved-plan-test-support.ts";
import { decodeDocument, encodeDocument } from "../state-codec.ts";
import { buildProjections } from "./plan-projection.ts";
import { approvedPlan } from "./plan-projection-test-support.ts";

import type { PlanOptions } from "./plan-projection-test-support.ts";
import type { ProjectionInput } from "./plan-projection.ts";

const NOW = "2026-12-14T10:00:00Z";

/**
 * the build input for the approved-hook stream as the pristine sandbox holds it
 * @param options what to vary in the plan
 * @param overrides what to replace in the input
 * @returns the input
 */
function inputOf(options: PlanOptions = {}, overrides: Partial<ProjectionInput> = {}): ProjectionInput {
  return { workId: "approved-hook", plan: approvedPlan(options), goal: charter("Approved hook."), state: stream("Plan the hook."), remainder: remainderOf("Direction."), now: NOW, ...overrides };
}

/**
 * builds and requires success
 * @param input the build input
 * @returns the three documents
 */
function built(input: ProjectionInput) {
  const outcome = buildProjections(input);

  if (outcome.status !== "built") throw new Error(`expected a build, got: ${outcome.findings.join('; ')}`);

  return outcome;
}

/**
 * decodes a document and re-encodes it, which only a canonical document survives byte for byte
 * @param kind the document kind
 * @param text the document
 * @returns the re-encoded text
 */
function reencoded(kind: "charter" | "stream" | "plan", text: string): string {
  const decoded = decodeDocument(text, kind, `works/approved-hook/${kind === "charter" ? "goal" : kind === "stream" ? "state" : "plan"}.mdcx`);

  if (decoded.status !== "decoded") throw new Error(JSON.stringify(decoded.issues));

  return encodeDocument(kind, { attributes: decoded.document.attributes as never, blocks: decoded.document.blocks as never });
}

/** one decoded entity, as the specs compare it */
interface Entity {
  readonly type: string;
  readonly ref: string;
  readonly attributes: Record<string, unknown>;
  readonly body?: string;
}

/**
 * decodes a built document into its entities and front matter
 * @param kind the document kind
 * @param text the document
 * @returns the front matter and the entities in order
 */
function entitiesOf(kind: "charter" | "stream" | "plan", text: string): { readonly front: Record<string, unknown>; readonly entities: Entity[] } {
  const decoded = decodeDocument(text, kind, `works/approved-hook/${kind === "charter" ? "goal" : kind === "stream" ? "state" : "plan"}.mdcx`);

  if (decoded.status !== "decoded") throw new Error(JSON.stringify(decoded.issues));

  return { front: decoded.document.attributes as unknown as Record<string, unknown>, entities: (decoded.document.blocks as unknown as Record<string, unknown>[]).filter((block) => "type" in block) as unknown as Entity[] };
}

describe("fn:buildProjections", () => {
  it("should split the plan by its headings into three byte-valid projections", () => {
    const outcome = built(inputOf());

    for (const [kind, text] of [["charter", outcome.goal], ["stream", outcome.state], ["plan", outcome.remainder]] as const) expect(reencoded(kind, text)).toBe(text);

    expect(outcome.goal).toContain("Ship the approved hook");
    expect(outcome.goal).toContain("Every plan builds three valid projections.");
    expect(outcome.state).toContain("**Current state**");
    expect(outcome.state).toContain("#task-HKE");
    expect(outcome.remainder).toContain("Build HKE after LFE");
    expect(outcome.remainder).not.toContain("Working directory");
    expect(outcome.remainder).not.toContain("Ship the approved hook");
  });

  it("should keep the criterion, scope, task, and evidence ids and the execution history the stream already holds", () => {
    const outcome = built(inputOf());
    const goal = entitiesOf("charter", outcome.goal).entities;
    const state = entitiesOf("stream", outcome.state);
    const task = (ref: string) => state.entities.find((entity) => entity.ref === ref);

    expect(goal.filter((entity) => entity.type === "criterion").map((entity) => [entity.ref, entity.body?.trim()])).toEqual([["sc-1", "Every document kind validates."], ["sc-2", "Every plan builds three valid projections."]]);
    expect(goal.find((entity) => entity.ref === "sc-1")?.attributes).toEqual({ expectedEvidence: "One fixture per kind validates" });
    expect(goal.filter((entity) => entity.type === "scope").map((entity) => [entity.ref, entity.attributes.disposition])).toEqual([["scope-contract", "in"], ["scope-runtime", "out"]]);
    expect(task("task-LFE")?.attributes).toMatchObject({ status: "done", evidence: expect.anything(), owner: { role: "Tech lead", agent: "tech-lead", checkpoint: "IMPLEMENTATION" } });
    expect(task("task-JSN")?.attributes.status).toBe("superseded");
    expect(task("task-HKE")?.attributes).toMatchObject({ status: "planned", targets: [], dependsOn: [], required: true, acceptance: [], owner: { role: "Generalist engineer", agent: "Leo", planned: { model: "sonnet", effort: "medium" }, checkpoint: "IMPLEMENTATION", review: ["🧪", "🐞"] } });
    expect(state.entities.map((entity) => entity.ref)).toEqual(expect.arrayContaining(["ev-contract-tests", "completion", "submission", "note-zod-only"]));
    expect(state.front).toMatchObject({ stateRevision: 8, planRevision: 2, updated: NOW });
    expect(state.entities.find((entity) => entity.type === "preamble")?.body).toContain("Current state");
  });

  it("should build the same bytes again from what it built, so a redelivered approval changes nothing", () => {
    const first = built(inputOf());
    const again = built(inputOf({}, { goal: first.goal, state: first.state, remainder: first.remainder }));

    expect(again.goal).toBe(first.goal);
    expect(again.state).toBe(first.state);
    expect(again.remainder).toBe(first.remainder);
    expect(again.notes).toContain("state.mdcx · unchanged");
  });

  it.each([["goal"], ["context"], ["requirements"], ["boundary"], ["out of scope"], ["tasks"], ["direction"]])("should refuse a plan without the %s heading and name it", (heading) => {
    const outcome = buildProjections(inputOf({ without: heading }));

    expect(outcome).toEqual({ status: "refused", findings: [expect.stringContaining(`no '${heading.charAt(0).toUpperCase()}${heading.slice(1)}' heading`)] });
  });

  it("should not need the Working environment heading, which the projections omit", () => {
    expect(buildProjections(inputOf({ without: "working environment" })).status).toBe("built");
  });

  it("should refuse headings out of order or repeated", () => {
    expect(buildProjections(inputOf({ swap: "boundary" }))).toEqual({ status: "refused", findings: [expect.stringContaining("out of order")] });
    expect(buildProjections({ ...inputOf(), plan: `${approvedPlan()}\n### 🎯 Goal\n\nAgain.\n` })).toEqual({ status: "refused", findings: [expect.stringContaining("'Goal' heading twice"), expect.stringContaining("'Goal' heading is out of order")] });
  });

  it("should not take a heading inside a code fence for a section", () => {
    const plan = approvedPlan().replace("Build HKE after LFE", "```\n### 🎯 Goal\n```\nBuild HKE after LFE");

    expect(buildProjections({ ...inputOf(), plan }).status).toBe("built");
  });

  it.each([[""], ["—"], ["unassigned"], ["TBD"]])("should refuse a task whose owner column says %j, never guessing one", (role) => {
    const outcome = buildProjections(inputOf({ role }));

    expect(outcome).toEqual({ status: "refused", findings: [expect.stringContaining("task-HKE has no owner")] });
  });

  it("should refuse a task ID that is not one, a duplicate, and a new task already marked done", () => {
    expect(buildProjections(inputOf({ id: "build-it" }))).toEqual({ status: "refused", findings: [expect.stringContaining("'build-it' is not a task ID")] });
    expect(buildProjections(inputOf({ id: "LFE", status: "planned" })).status).toBe("refused");
    expect(buildProjections(inputOf({ status: "done" }))).toEqual({ status: "refused", findings: [expect.stringContaining("task-HKE is new and marked 'done'")] });
  });

  it("should report every heading and task problem at once, so one repair fixes them all", () => {
    const plan = approvedPlan({ without: "boundary", status: "done" }).replace("| LFE | Define the contract. | done | Tech lead |", "| LFE | Define the contract. | done | TBD |");

    expect(buildProjections({ ...inputOf(), plan })).toEqual({
      status: "refused",
      findings: [expect.stringContaining("no 'Boundary' heading"), expect.stringContaining("task-LFE has no owner"), expect.stringContaining("task-HKE is new and marked 'done'")],
    });
  });

  it("should refuse a Tasks section with no table", () => {
    expect(buildProjections(inputOf({ tasks: "Do the work." }))).toEqual({ status: "refused", findings: [expect.stringContaining("no task table")] });
  });

  it("should leave planned settings out when the model or effort is unavailable", () => {
    const tasks = ["| ID | Description | Status | Delivery role | Agent | Model | Effort | Review | Change |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |", "| HKE | Build it. | planned | Human owner | — | unavailable — no AI runtime | unavailable | — | new |"].join("\n");
    const outcome = built(inputOf({ tasks }));

    const task = entitiesOf("stream", outcome.state).entities.find((entity) => entity.ref === "task-HKE");

    expect(task?.attributes.owner).toEqual({ role: "Human owner" });
  });

  it("should refuse a stream document that does not parse and a charter that does not", () => {
    expect(buildProjections(inputOf({}, { state: "not a document" }))).toEqual({ status: "refused", findings: [expect.stringContaining("state.mdcx does not parse")] });
    expect(buildProjections(inputOf({}, { goal: "not a charter" }))).toEqual({ status: "refused", findings: [expect.stringContaining("goal.mdcx does not parse")] });
  });

  it("should start a charter on a first approval from the workspace the plan names", () => {
    const outcome = built(inputOf({}, { goal: undefined, remainder: undefined }));

    const { front } = entitiesOf("charter", outcome.goal);

    expect(front).toMatchObject({ workId: "approved-hook", revision: 1, created: NOW, specification: { sourceKind: "none", verificationStatus: "not-applicable" }, anchors: [{ kind: "jj", locator: "/Users/example/workspace", revisionSemantics: "Change ids" }] });
    expect(outcome.notes[0]).toContain("goal.mdcx · created");
    expect(buildProjections(inputOf({ environment: "In the repository." }, { goal: undefined }))).toEqual({ status: "refused", findings: [expect.stringContaining("needs a workspace anchor")] });
  });
});

describe("fn:buildProjections stable ids", () => {
  const FIRST = "Every document kind validates.";
  const criteria = (goal: string) => entitiesOf("charter", goal).entities.filter((entity) => entity.type === "criterion").map((entity) => [entity.ref, entity.body?.trim()]);

  it("should keep an old id on its old text when a requirement is inserted above it", () => {
    const plan = approvedPlan().replace(`- ${FIRST}`, `- A brand-new first requirement.\n- ${FIRST}`);
    const outcome = built(inputOf({}, { plan }));
    const goal = entitiesOf("charter", outcome.goal).entities;

    expect(criteria(outcome.goal)).toContainEqual(["sc-1", FIRST]);
    expect(criteria(outcome.goal)).toContainEqual(["sc-2", "A brand-new first requirement."]);
    expect(goal.find((entity) => entity.ref === "sc-1")?.attributes).toEqual({ expectedEvidence: "One fixture per kind validates" });
  });

  it("should keep every id and its evidence when requirements are reordered", () => {
    const plan = approvedPlan();
    const lines = /### .*Requirements\n([\s\S]*?)\n###/.exec(plan)?.[1] ?? "";
    const reversed = lines.split("\n").filter((line) => line.startsWith("- ")).reverse().join("\n");
    const outcome = built(inputOf({}, { plan: plan.replace(lines, reversed) }));

    expect(criteria(outcome.goal)).toEqual(expect.arrayContaining([["sc-1", FIRST]]));
    expect(entitiesOf("charter", outcome.goal).entities.find((entity) => entity.ref === "sc-1")?.attributes).toEqual({ expectedEvidence: "One fixture per kind validates" });
  });

  const REPLACED = approvedPlan().replace(`- ${FIRST}\n- Every plan builds three valid projections.`, "- Every document kind validates against its schema.");

  it("should refuse to hand a cited id to reworded text, naming the id and its citers", () => {
    const outcome = buildProjections(inputOf({}, { plan: REPLACED }));

    expect(outcome).toMatchObject({ status: "refused" });
    expect((outcome as { findings: string[] }).findings).toEqual([expect.stringMatching(/^sc-1 is cited by state\.mdcx \(\d+\)/)]);
  });

  it("should keep the id and the evidence of a cited requirement the plan marks with its id, and drop the marker from the text", () => {
    const outcome = built(inputOf({}, { plan: REPLACED.replace("validates against its schema.", "validates against its schema. (sc-1)") }));

    expect(criteria(outcome.goal)).toContainEqual(["sc-1", "Every document kind validates against its schema."]);
    expect(entitiesOf("charter", outcome.goal).entities.find((entity) => entity.ref === "sc-1")?.attributes).toEqual({ expectedEvidence: "One fixture per kind validates" });
  });

  it("should refuse a replacement whose only citer is a decision, review, or journal segment", () => {
    const outcome = buildProjections(inputOf({}, { plan: REPLACED, goal: charter("Approved hook.").replaceAll("sc-1", "sc-3"), citations: [{ path: "reviews/eng.md", text: "Finding against sc-3." }] }));

    expect(outcome).toMatchObject({ status: "refused" });
    expect((outcome as { findings: string[] }).findings).toEqual([expect.stringContaining("reviews/eng.md (1)")]);
  });

  it("should let an id nothing cites follow an edit in place", () => {
    const outcome = built(inputOf({}, { plan: REPLACED, goal: charter("Approved hook.").replaceAll("sc-1", "sc-3") }));

    expect(criteria(outcome.goal)).toContainEqual(["sc-3", "Every document kind validates against its schema."]);
  });

  it("should refuse a keep marker that names no entry the charter holds", () => {
    expect(buildProjections(inputOf({}, { plan: REPLACED.replace("its schema.", "its schema. (sc-9)") }))).toMatchObject({ status: "refused" });
  });

  it("should name a new requirement above every id the stream's tasks cite", () => {
    const outcome = built(inputOf({}, { state: `${stream("Plan the hook.")}\nEvidence cites sc-7.\n` }));
    const refs = criteria(outcome.goal).map(([ref]) => ref);

    expect(refs).toEqual(["sc-1", "sc-8"]);
  });

  it("should keep a scope entry's ref and attributes through an edit", () => {
    const before = entitiesOf("charter", built(inputOf()).goal).entities.find((entity) => entity.type === "scope" && entity.attributes.disposition === "in");
    const body = (before?.body ?? "").trim();
    const outcome = built(inputOf({}, { plan: approvedPlan().replace(body, `${body} (widened)`) }));
    const after = entitiesOf("charter", outcome.goal).entities.find((entity) => entity.ref === before?.ref);

    expect(after?.body?.trim()).toBe(`${body} (widened)`);
  });

  it("should update a task's body when its description is edited and its body was the old description", () => {
    const state = built(inputOf({}, { plan: approvedPlan().replace("Build the projections from the plan.", "Build the projections from the approved plan.") })).state;

    expect(entitiesOf("stream", state).entities.find((entity) => entity.ref === "task-HKE")?.body).toContain("from the approved plan");
  });
});

describe("fn:buildProjections subheadings", () => {
  const TABLE = ["| ID | Description | Status | Delivery role | Agent | Model | Effort | Review | Change |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"];
  const PLAN = [
    "# Nightly report",
    "",
    "## 🎯 Goal",
    "",
    "Operators read one nightly report instead of three dashboards.",
    "",
    "## 🧭 Context",
    "",
    "- **Current state** — Three dashboards each show a part of the night.",
    "",
    "## 📋 Requirements",
    "",
    "- The report lists every failed job.",
    "",
    "### Expected Delivery",
    "",
    "- A report generator with its tests.",
    "",
    "## 🚧 Boundary",
    "",
    "- The report generator.",
    "",
    "### Rollout notes",
    "",
    "Ship behind the existing nightly schedule.",
    "",
    "## ✂️ Out of Scope",
    "",
    "- Alerting — declined.",
    "",
    "## 📍 Working environment",
    "",
    "Working directory: /Users/example/report, a jj workspace.",
    "",
    "## 🗂️ Tasks",
    "",
    "Rows group by checkpoint.",
    "",
    "### EXPLORE",
    "",
    ...TABLE,
    "| QRY | Survey the job outcome sources. | planned | Data architect | Nia | opus | high | — | new |",
    "",
    "### Dependencies",
    "",
    "The job outcome store must stay readable.",
    "",
    "### IMPLEMENTATION",
    "",
    ...TABLE,
    "| GEN | Generate the report from job outcomes. | planned | Generalist engineer | Max | sonnet | medium | 🧪 | new |",
    "| FMT | Format failed jobs first. | planned | Generalist engineer | Max | sonnet | medium | — | new |",
    "",
    "### REVIEW",
    "",
    ...TABLE,
    "| AUD | Review the generator against the requirements. | planned | Code quality critic | Vic | opus | high | — | new |",
    "",
    "## Followups",
    "",
    "Retire the three dashboards.",
    "",
    "## 🧪 Verification",
    "",
    "Compare a single report with the dashboards.",
    "",
    "## 🛠️ Direction",
    "",
    "Survey with QRY, build GEN then FMT, and close with AUD.",
    "",
  ].join("\n");

  describe.each([
    ["level-two", PLAN],
    ["level-three", PLAN.replaceAll(/^## /gm, "### ")],
  ])("with %s sections", (_, plan) => {
    const outcome = built(inputOf({}, { plan, goal: undefined, remainder: undefined }));

    it("should project every row of every checkpoint table under its checkpoint and keep the checkpoints out of plan.mdcx", () => {
      const tasks = entitiesOf("stream", outcome.state).entities;
      const checkpointOf = (ref: string) => (tasks.find((entity) => entity.ref === ref)?.attributes.owner as { readonly checkpoint?: string } | undefined)?.checkpoint;

      expect(["task-QRY", "task-GEN", "task-FMT", "task-AUD"].map(checkpointOf)).toEqual(["EXPLORE", "IMPLEMENTATION", "IMPLEMENTATION", "REVIEW"]);

      for (const text of ["EXPLORE", "IMPLEMENTATION", "REVIEW", "Rows group by checkpoint", "Survey the job outcome sources", "Generate the report", "Format failed jobs", "Review the generator", "| ID |"]) expect(outcome.remainder).not.toContain(text);
    });

    it("should keep Expected Delivery under Requirements in the charter and out of plan.mdcx", () => {
      const criteria = entitiesOf("charter", outcome.goal).entities.filter((entity) => entity.type === "criterion").map((entity) => entity.body?.trim());

      expect(criteria).toEqual(["The report lists every failed job.", "A report generator with its tests."]);
      expect(outcome.remainder).not.toContain("Expected Delivery");
    });

    it("should save a subheading the plan direction does not place in its section, and every section it does not name, in plan.mdcx", () => {
      const scope = entitiesOf("charter", outcome.goal).entities.filter((entity) => entity.type === "scope").map((entity) => entity.body?.trim());

      expect(scope).toEqual(["The report generator.", "Alerting — declined."]);

      for (const text of ["Rollout notes", "Ship behind the existing nightly schedule.", "Dependencies", "The job outcome store must stay readable.", "🧪 Verification", "Compare a single report with the dashboards.", "Followups", "Retire the three dashboards.", "Survey with QRY"]) expect(outcome.remainder).toContain(text);
    });
  });
});
