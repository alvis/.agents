import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { approvedPlan } from "../../scripts/state-tools/plan-projection-test-support.ts";
import { approvalWording, decideSubmission, lastAssistantTurn, presentsPlan, readTranscriptTail, TRANSCRIPT_TAIL_BYTES } from "./approval-intent.ts";

const PLAN = approvedPlan();

/** a drafted pull-request body, whose Goal, Requirements, and Context headings do not make it a plan */
const PR_BODY = "📌\n\nSummary.\n\n## 🎯 Goal\nShip.\n\n## ✅ Requirements\n- one\n\n## 🧵 Context\nWhy.\n\n## ⚠️ Risk\nLow.";

/**
 * a Claude Code transcript line
 * @param type who speaks
 * @param content the message content
 * @returns the JSON line
 */
const claude = (type: "user" | "assistant", content: unknown): string => JSON.stringify({ type, message: { role: type, content } });

/**
 * a Codex rollout transcript line
 * @param role who speaks
 * @param text the message text
 * @returns the JSON line
 */
const codex = (role: "user" | "assistant", text: string): string => JSON.stringify({ type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } });

/** a Claude transcript whose last assistant turn presented the plan */
const PRESENTED = [claude("user", "Plan the change."), claude("assistant", [{ type: "tool_use", id: "t" }]), claude("user", [{ type: "tool_result", tool_use_id: "t" }]), claude("assistant", [{ type: "text", text: PLAN }])].join("\n");

/** a Claude transcript whose last assistant turn answered a question rather than presenting a plan */
const ANSWERED = [PRESENTED, claude("user", "Why two tasks?"), claude("assistant", [{ type: "text", text: "Because the tests need their own slice." }])].join("\n");

describe("fn:approvalWording", () => {
  it.each([
    ["implement the plan", "explicit"],
    ["Implement the plan.\n\nBtw, the stop hook printed a warning earlier.", "explicit"],
    ["go ahead with the plan", "explicit"],
    ["Approve the revised plan as written.", "explicit"],
    ["The plan is approved, thanks!", "explicit"],
    ["Please start implementation of this plan now", "explicit"],
    ["approve", "contextual"],
    ["Approved.", "contextual"],
    ["approve, skip both cut items", "contextual"],
    ["yes, implement it", "contextual"],
    ["OK go ahead", "contextual"],
    ["LGTM. Ship it!", "contextual"],
    ["Looks good, let's do it. Also keep the old flag name.", "contextual"],
    ['approve the plan. see the issue in [Thread: Ladder] too\n\n<t3_context version="1">\n<context kind="thread" id="t">\nThe user attached this thread as reference material. Do not message or change it unless asked.\n</context>\n</t3_context>', "explicit"],
    ["approve\n<pasted_content id=\"p\">\nnot ready, hold until Monday\n</pasted_content>", "contextual"],
  ] as const)("should read %j as %s approval", (prompt, wording) => {
    expect(approvalWording(prompt)).toBe(wording);
  });

  it.each([
    "yes",
    "looks good",
    "don't implement yet",
    "Do not implement the plan.",
    "I don't approve this plan.",
    "The plan is not approved.",
    "implement the plan, but not yet",
    "Implement the plan; wait for my review first.",
    "approve? no, revise task 2",
    "What does 'approve' mean?",
    "what does approve mean?",
    "Implement the plan?",
    "Can you implement the plan?",
    "Explain 'Implement the plan.'",
    "He said \"go ahead with the plan\", but I need to think.",
    "`Implement the plan.`",
    "```\nimplement the plan\n```",
    "> approve\n\nThat is what the doc says to type.",
    "implement the plan if the tests pass",
    "implement the alternative instead",
    "Hold off, then go ahead tomorrow",
    "Go ahead and revise the plan",
    "go ahead and update the plan to use Redis",
    "Proceed and add a rollback section to the plan",
    "go ahead and delete the release branch",
    "Implement the plan... actually never mind",
    "approve. Scratch that, keep thinking.",
    "If the tests pass, go ahead",
    "implement the plan, but first ask me about the schema",
    "Implement the plan, except task 3",
    "    implement the plan",
    "Notes:\n\n    implement the plan",
    "approve the plan\n    but actually hold",
    "approve the plan, I changed my mind",
    "Go ahead with the plan; put it on hold until Monday.",
    "Review status: APPROVED",
    "Go ahead, when the tests pass",
    "Approve, assuming CI is green",
    "approved, pending review from Sam",
    "Approve, or should we wait?",
    "Approve. Not the migration though.",
    "Implement the plan, provided the API is stable",
    "go ahead with the plan as long as nothing breaks",
    "Go ahead, other than task 3",
    "Approve, apart from the migration",
    "Implement the plan, aside from task 3",
    "Approve, minus the migration",
    "Go ahead without task 3",
    "Go ahead, though hold the migration",
    "Go ahead, and delete the release branch",
    "Approve, then delete the release branch",
    "Go ahead, save for task 3",
    "Go ahead, just not the migration",
    "approve <b>unless</b> the tests fail",
    "<t3_context>\napprove the plan\n</t3_context>",
    "approve the plan\n<b>Note</b>: not the migration, hold until Monday\nthanks <b>a lot</b>",
  ])("should not read %j as approval", (prompt) => {
    expect(approvalWording(prompt)).toBeUndefined();
  });
});

describe("fn:lastAssistantTurn", () => {
  it("should return the assistant text after the last user prompt, skipping tool traffic", () => {
    expect(lastAssistantTurn(PRESENTED, "approve")).toBe(PLAN);
  });

  it("should return the previous turn when the current prompt is already in the transcript", () => {
    expect(lastAssistantTurn(`${PRESENTED}\n${claude("user", "approve")}`, "approve")).toBe(PLAN);
  });

  it("should include a plan shown only through ExitPlanMode", () => {
    const shown = [claude("user", "Plan it."), claude("assistant", [{ type: "text", text: "Here is my plan." }, { type: "tool_use", name: "ExitPlanMode", input: { plan: PLAN } }]), claude("user", [{ type: "tool_result", is_error: true, content: "The client captured your proposed plan." }])].join("\n");

    expect(lastAssistantTurn(shown, "approve")).toContain(PLAN);
  });

  it("should yield nothing when another user message came after the plan", () => {
    const interrupted = [PRESENTED, claude("user", "run the tests first"), claude("assistant", [{ type: "tool_use", name: "Bash", input: {} }])].join("\n");

    expect(lastAssistantTurn(`${PRESENTED}\n${claude("user", "run the tests first")}`, "go ahead")).toBeUndefined();
    expect(lastAssistantTurn(interrupted, "go ahead")).toBe("");
  });

  it("should fail closed when any user entry separates the plan from the prompt, such as an interruption or injected context", () => {
    expect(lastAssistantTurn(`${PRESENTED}\n${claude("user", [{ type: "text", text: "[Request interrupted by user]" }])}`, "go ahead")).toBeUndefined();
    expect(lastAssistantTurn([codex("assistant", "<proposed_plan>\n</proposed_plan>"), codex("user", "<environment_context>\n</environment_context>")].join("\n"), "go ahead")).toBeUndefined();
  });

  it("should look past a compaction and the local command that ran it to the plan presented before them", () => {
    const compacted = [
      PRESENTED,
      JSON.stringify({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" }),
      JSON.stringify({ type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation." } }),
      JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "<local-command-caveat>The command below was run locally.</local-command-caveat>" } }),
      claude("user", "<command-name>/compact</command-name>\n<command-message>compact</command-message>"),
      claude("user", "<local-command-stdout>Compacted</local-command-stdout>"),
    ].join("\n");

    expect(lastAssistantTurn(compacted, "approve")).toBe(PLAN);
  });

  it("should answer the reply to a local command such as `/goal`, not the plan presented before it", () => {
    const redirected = [PRESENTED, claude("user", "<command-name>/goal</command-name>\n<command-args>fix the flaky test first</command-args>"), claude("assistant", [{ type: "text", text: "Goal set. The flaky test is fixed; shall I proceed?" }])].join("\n");

    expect(lastAssistantTurn(redirected, "go ahead")).toBe("Goal set. The flaky test is fixed; shall I proceed?");
  });

  it("should read a Codex rollout", () => {
    expect(lastAssistantTurn([codex("user", "Plan it."), codex("assistant", "<proposed_plan>\n# Plan\n</proposed_plan>"), codex("user", "approve")].join("\n"), "approve")).toContain("<proposed_plan>");
  });

  it("should skip a partial first line and unrecognized entries", () => {
    expect(lastAssistantTurn(`ial line"}\n{"type":"summary"}\n${claude("assistant", [{ type: "text", text: PLAN }])}`, "approve")).toBe(PLAN);
    expect(lastAssistantTurn('{"kind":"other"}', "approve")).toBeUndefined();
  });
});

describe("fn:presentsPlan", () => {
  it.each([
    ["a plan with its required headings", PLAN, true],
    ["a Codex proposed plan", "<proposed_plan>\nShip it.\n</proposed_plan>", true],
    ["a lone summary heading", "## Plan for next steps\nLater.", false],
    ["headings inside code", `\`\`\`\n${PLAN}\n\`\`\``, false],
    ["a plan missing a required heading", approvedPlan({ without: "direction" }), false],
    ["a drafted pull-request body", PR_BODY, false],
    ["a review body with a combined heading", "### 🎯 Goal and Requirements\nDiverges.\n\n### 🧪 Tests\nConvincing.", false],
  ])("should judge %s", (_, turn, presented) => {
    expect(presentsPlan(turn)).toBe(presented);
  });
});

describe("fn:decideSubmission", () => {
  it.each([
    ["Implement the plan.", { approved: true, plan: null }],
    ["The user approved the plan. Implement the plan in plan.md.", { approved: true, plan: null }],
    ["Implement the following plan:\n\n# Goal\nDeliver.", { approved: true, plan: "# Goal\nDeliver." }],
    ["PLEASE IMPLEMENT THIS PLAN:\n# Goal\nDeliver.", { approved: true, plan: "# Goal\nDeliver." }],
    ["Implement the following plan:\n\n", { approved: false }],
    ["PLEASE IMPLEMENT THIS PLAN:\n", { approved: false }],
  ])("should honor the host submission %j without a transcript", (prompt, verdict) => {
    expect(decideSubmission(prompt, undefined)).toEqual(verdict);
  });

  it("should accept wording that names the plan without a transcript", () => {
    expect(decideSubmission("go ahead with the plan", undefined)).toEqual({ approved: true, plan: null });
  });

  it("should accept contextual wording right after the assistant presented a plan", () => {
    expect(decideSubmission("approve, skip both cut items", PRESENTED)).toEqual({ approved: true, plan: null });
  });

  it.each([
    ["without a transcript", undefined],
    ["when the last assistant turn presented no plan", ANSWERED],
    ["when the transcript is unrecognized", '{"kind":"other"}'],
    ["when the last assistant turn drafted a pull-request body", [claude("user", "Draft the PR."), claude("assistant", [{ type: "text", text: PR_BODY }])].join("\n")],
  ])("should refuse contextual wording %s", (_, transcript) => {
    expect(decideSubmission("go ahead", transcript)).toEqual({ approved: false });
  });

  it("should refuse a negated submission even after a presented plan", () => {
    expect(decideSubmission("don't implement yet", PRESENTED)).toEqual({ approved: false });
  });
});

describe("fn:readTranscriptTail", () => {
  it("should read only the transcript's tail", () => {
    const directory = mkdtempSync(join(tmpdir(), "approval-transcript-"));

    try {
      const path = join(directory, "transcript.jsonl");

      writeFileSync(path, `${"x".repeat(TRANSCRIPT_TAIL_BYTES)}${PRESENTED}`);

      expect(Buffer.byteLength(readTranscriptTail(path) ?? "")).toBe(TRANSCRIPT_TAIL_BYTES);
      expect(readTranscriptTail(path)?.endsWith(PRESENTED)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([["a relative path", "transcript.jsonl"], ["a missing file", "/nonexistent/transcript.jsonl"], ["a non-string", 42]])("should yield nothing for %s", (_, path) => {
    expect(readTranscriptTail(path)).toBeUndefined();
  });
});
