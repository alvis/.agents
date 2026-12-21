#!/usr/bin/env bun
/**
 * decides whether a user's submission approves the plan the assistant presented, for the approval hook (`approve-plan`)
 *
 * a false approval starts execution, so the wording must approve on its own, outside quotes and code, with no hold, condition, negation, or question anywhere in the message; wording that names no plan, such as "approve" or "go ahead", counts only when the transcript shows the previous assistant turn presented one
 */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { isAbsolute } from "node:path";

import { isFence, REQUIRED, sectionHeading } from "../../scripts/state-tools/plan-headings.ts";

/** the verdict on a submission */
export type SubmissionVerdict = { readonly approved: false } | { readonly approved: true; readonly plan: string | null };

/** how a clause approves: `explicit` names the plan, `contextual` relies on the plan just presented */
export type ApprovalWording = "explicit" | "contextual";

/** the transcript bytes read from its end: an assistant turn presenting a plan is far smaller, and reading a long session's whole transcript on every prompt would delay each submission */
export const TRANSCRIPT_TAIL_BYTES = 4 * 1024 * 1024;

/** prompts a host sends when its own plan UI was approved, carrying the plan after the prefix */
const HOST_PREFIXES = [
  "Implement the following plan:\n\n",
  "PLEASE IMPLEMENT THIS PLAN:\n",
  "A previous agent produced the plan below to accomplish the user's task. Implement the plan in a fresh context. Treat the plan as the source of user intent, re-read files as needed, and carry the work through implementation and verification.\n\n",
] as const;

/** prompts a host sends verbatim when its own plan UI was approved */
const HOST_PROMPTS = new Set(["Implement the plan.", "The user approved the plan. Implement the plan in plan.md."]);

/** what a clause may lead with or end on without changing its meaning */
const FILLER = String.raw`(?:yes|yep|yeah|yup|ok|okay|sure|great|perfect|alright|all right|cool|thanks|thank you|lgtm|looks good(?: to me)?|sounds good|good|nice|please|now|then|so|btw)`;

/** what an approval may name: the plan itself, or `it`/`this`/`that` pointing at what was just presented */
const OBJECT = String.raw`(?:it|this|that|(?:the|this|that|your|our)(?: [a-z-]+)? (?:plan|proposal))`;

/** how an approval may end */
const TAIL = String.raw`(?: (?:as (?:is|written|proposed|planned|described)|now|please|then|right away|in full))*`;

/** a clause that approves, matched against the whole clause */
const APPROVAL = new RegExp(
  "^(?:" +
    [
      String.raw`(?:i |we )?(?:approve|approved|accept|accepted)(?: ${OBJECT})?${TAIL}`,
      String.raw`${OBJECT} (?:is )?(?:approved|accepted|good to go)`,
      String.raw`(?:go ahead|proceed|carry on)(?: with ${OBJECT})?${TAIL}`,
      String.raw`(?:let'?s |you can |please )?(?:implement|execute)(?: ${OBJECT})?${TAIL}`,
      String.raw`(?:let'?s |you can |please )?(?:build|start|begin|run with|carry out|ship|do) ${OBJECT}${TAIL}`,
      String.raw`(?:start|begin) (?:implementing|implementation|executing|execution|the implementation)(?: (?:of|on) ${OBJECT})?${TAIL}`,
      String.raw`(?:let'?s go|let'?s do it|ship it|go for it|make it so)`,
    ].join("|") +
    ")$",
);

/** a clause that holds execution back, retracts, or excludes part of the plan, which cancels any approval in the same message */
const HOLD = /^(?:not|wait|hold (?:on|off)|no|nope|nah|stop|later|cancel|never ?mind|scratch that|actually|on second thought|hmm+|first|(?:don'?t|do not|never) (?:yet|start|begin|implement|proceed|execute|go|build|do|make|change|edit|write|code|commit|run|act))\b/;

/** a condition or exception wherever it appears, which makes approval conditional or partial and so cancels any approval in the same message */
const CONDITION = /\b(?:if|unless|until|once|when|whenever|after|before|provided|providing|assuming|pending|as long as|so long as|subject to|except|excluding|other than|apart from|aside from|save for|minus|without|in case|depending on)\b/;

/** a retraction or deferral wherever it appears in a clause, which cancels any approval in the same message */
const RETRACTION = /\b(?:changed? my mind|change of plans?|hold|not ready|reconsider|never ?mind|scratch that|on second thought)\b/;

/** a negation, which in any clause cancels the message: it negates the approval or carves something out of it, as in "just not the migration" */
const NEGATION = /\b(?:not|never|no)\b|n't\b/;

/** an approving verb, whose presence in a question cancels the message */
const APPROVING_VERB = /\b(?:approve|approved|accept|accepted|implement|execute|proceed|go ahead)\b/;

/** a clause asking for the plan to change, which means it is not yet the plan the user approves */
const REVISION = /\b(?:revise|update|change|add|rework|rewrite|fix|modify|edit|amend|adjust|redo|drop|remove|replace|rename|split|merge)\b.*\b(?:plan|proposal|task|step|section)s?\b/;

/** one clause of the user's own words */
interface Clause {
  readonly text: string;
  /** a question mark ends its sentence */
  readonly question: boolean;
  /** a joining word ("and", "but", "then", or "also") ties it to another clause of its sentence */
  readonly joined: boolean;
}

/**
 * removes what the user quotes rather than says: tagged blocks a host attaches, such as T3 Code's `<t3_context>` or pasted content, fenced and indented code, inline code, quoted blocks, and quoted strings
 * @param prompt the submission
 * @returns the user's own words, lowercased
 */
export function ownWords(prompt: string): string {
  return prompt
    // a host-attached block's own wording, such as "do not change it unless asked", is not the user's and must not cancel their approval
    .replace(/^[ \t]*<([a-z][\w:-]*)(?:\s[^>\n]*)?>(?:(?!<\/\1>)[\s\S])*<\/\1>[ \t]*$/gim, " ")
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, " ")
    // an indented code block opens the text or follows a blank line; an indented continuation line is still prose
    .replace(/(^|\n[ \t]*\n)(?: {4}|\t)[^\n]*(?:\n(?: {4}|\t)[^\n]*)*/g, "$1 ")
    .replace(/`[^`]*`/g, " ")
    .replace(/^[ \t]*>.*$/gm, " ")
    .replace(/"[^"]*"|“[^”]*”|‘[^’]*’/g, " ")
    .replace(/(^|[^\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu, "$1 ")
    .replace(/’/g, "'")
    .toLowerCase();
}

/**
 * splits words into sentences, then into clauses at commas and joining words; a colon does not split, so "status: approved" stays one clause that approves nothing
 * @param words the user's own words
 * @returns the clauses, stripped of leading and trailing filler, each marked as a question when its sentence asks one
 */
function clausesOf(words: string): Clause[] {
  const clauses: Clause[] = [];
  const filler = new RegExp(String.raw`^(?:${FILLER}\b[\s!]*)+|(?:[\s]+${FILLER})+$`, "g");

  for (const [, sentence = "", ends = ""] of words.matchAll(/([^.!?;\n]*)([.!?;\n]*)/g)) {
    // a joining word that opens the sentence starts a remark rather than joining a clause
    for (const piece of sentence.replace(/^\s*(?:and|but|then|also)\b/, "").split(",")) {
      // a comma before the joining word still joins, so "go ahead, and delete the branch" asks for more than approval
      const pieces = piece.split(/\b(?:and|but|then|also)\b/);
      const parts = pieces.map((part) => part.replace(/\s+/g, " ").trim().replace(filler, "").trim()).filter((part) => part !== "");

      for (const text of parts) clauses.push({ text, question: ends.includes("?"), joined: pieces.length > 1 });
    }
  }

  return clauses;
}

/**
 * reads approval from a submission's own wording
 * @param prompt the submission
 * @returns how it approves, or undefined when it does not, or when a hold, a retraction, a condition, a requested revision, a negated approval, or a questioned approval cancels it
 */
export function approvalWording(prompt: string): ApprovalWording | undefined {
  const clauses = clausesOf(ownWords(prompt));
  let found: ApprovalWording | undefined;

  for (const clause of clauses) {
    if (HOLD.test(clause.text) || CONDITION.test(clause.text) || RETRACTION.test(clause.text) || REVISION.test(clause.text) || NEGATION.test(clause.text)) return undefined;

    if (APPROVING_VERB.test(clause.text) && clause.question) return undefined;

    if (!APPROVAL.test(clause.text)) continue;

    if (clause.question) return undefined;

    found = found === "explicit" || /\b(?:plan|proposal)\b/.test(clause.text) ? "explicit" : "contextual";
  }

  // "go ahead and delete the branch" asks for something else: a clause joined to an approval must approve too
  if (clauses.some((clause) => clause.joined && !APPROVAL.test(clause.text))) return undefined;

  return found;
}

/** how Claude Code records a slash command the user ran locally and its output */
const LOCAL_COMMAND = /^\s*<(?:command-name|local-command-stdout|local-command-stderr)>/;

/** one transcript entry: a user message with its text, assistant output with the texts and plans it showed, or an aside that is no conversation turn, such as a compaction summary or a local slash command */
type Entry = { readonly role: "user"; readonly text: string } | { readonly role: "assistant"; readonly texts: string[] } | { readonly role: "aside" };

/**
 * finds what the assistant showed in its turn just before the current prompt, in a Claude Code or Codex transcript
 * @param transcript the transcript's JSON lines, possibly starting mid-line
 * @param prompt the current submission, which the host may already have recorded
 * @returns the turn's text, empty when it showed none, or undefined when no assistant turn directly precedes the prompt
 */
export function lastAssistantTurn(transcript: string, prompt: string): string | undefined {
  const entries: Entry[] = [];
  let aside = false;

  for (const line of transcript.split("\n")) {
    let parsed: Record<string, unknown>;

    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const entry = entryOf(parsed);
    const previous = entries.at(-1);

    if (entry === undefined) continue;

    // an aside leaves the plan before it as the previous turn, but output after it, such as the reply to `/goal`, is a new turn the user answers instead
    if (entry.role === "aside") aside = true;
    else if (entry.role === "assistant" && previous?.role === "assistant" && !aside) previous.texts.push(...entry.texts);
    else {
      entries.push(entry);
      aside = false;
    }
  }

  const last = entries.at(-1);

  if (last?.role === "user" && last.text.trim() === prompt.trim()) entries.pop();

  const turn = entries.at(-1);

  return turn?.role === "assistant" ? turn.texts.join("\n") : undefined;
}

/**
 * reads one transcript entry as a user message or assistant output
 * @param entry the parsed line
 * @returns the entry, or undefined when it is neither, such as a tool result or injected context
 */
function entryOf(entry: Record<string, unknown>): Entry | undefined {
  const payload = entry.payload as { type?: unknown; role?: unknown; content?: unknown } | undefined;

  // codex rollout: {type: "response_item", payload: {type: "message", role, content: [{type: "input_text" | "output_text", text}]}}
  if (entry.type === "response_item" && payload?.type === "message") {
    if (payload.role === "user") return { role: "user", text: textsOf(payload.content, "input_text").join("\n") };

    return payload.role === "assistant" ? { role: "assistant", texts: textsOf(payload.content, "output_text") } : undefined;
  }

  const content = (entry.message as { content?: unknown } | undefined)?.content;

  // claude code: {type: "user" | "assistant", message: {content: string | [{type: "text" | "tool_use" | "tool_result", ...}]}}; a plan shown through ExitPlanMode lives only in its tool input
  if (entry.type === "assistant") return { role: "assistant", texts: [...textsOf(content, "text"), ...exitPlans(content)] };

  // a compaction summary and a local slash command such as `/compact` are not conversation turns: the plan shown before them is still the one the user answers
  if (entry.type !== "user" || entry.isMeta === true) return undefined;

  if (entry.isCompactSummary === true) return { role: "aside" };

  if (typeof content === "string") return LOCAL_COMMAND.test(content) ? { role: "aside" } : { role: "user", text: content };

  const texts = textsOf(content, "text");

  return texts.length > 0 ? { role: "user", text: texts.join("\n") } : undefined;
}

/**
 * collects the text blocks of a message's content
 * @param content the content array
 * @param type the block type carrying text
 * @returns the texts
 */
function textsOf(content: unknown, type: string): string[] {
  if (!Array.isArray(content)) return [];

  return content.flatMap((block: { type?: unknown; text?: unknown }) => (block.type === type && typeof block.text === "string" ? [block.text] : []));
}

/**
 * collects the plans an assistant message showed through ExitPlanMode
 * @param content the content array
 * @returns the plans
 */
function exitPlans(content: unknown): string[] {
  if (!Array.isArray(content)) return [];

  return content.flatMap((block: { type?: unknown; name?: unknown; input?: { plan?: unknown } }) => (block.type === "tool_use" && block.name === "ExitPlanMode" && typeof block.input?.plan === "string" ? [block.input.plan] : []));
}

/**
 * tells whether an assistant turn presents a plan: Codex's proposed-plan block, or, outside code, every section heading `approve-plan` needs to project a plan
 * @param turn the turn's text
 * @returns true when it presents a plan
 */
export function presentsPlan(turn: string): boolean {
  if (/<proposed_plan>/.test(turn)) return true;

  const found = new Set<string>();
  let fenced = false;

  for (const line of turn.split("\n")) {
    if (isFence(line)) fenced = !fenced;

    const name = fenced ? undefined : sectionHeading(line)?.name;

    if (name !== undefined) found.add(name);
  }

  return REQUIRED.every((heading) => found.has(heading));
}

/**
 * decides whether a submission approves the presented plan
 * @param prompt the submission
 * @param transcript the transcript's tail, or undefined when the host supplied none
 * @returns the verdict, with the plan the submission carried when it carried one
 */
export function decideSubmission(prompt: string, transcript: string | undefined): SubmissionVerdict {
  const trimmed = prompt.trim();
  const prefix = HOST_PREFIXES.find((candidate) => trimmed.startsWith(candidate.trimEnd()));

  if (prefix !== undefined) {
    // a host prefix that carries no plan approves nothing, and its own words must not read as approval
    if (!trimmed.startsWith(prefix)) return { approved: false };

    const plan = trimmed.slice(prefix.length);

    return /\S/.test(plan) ? { approved: true, plan } : { approved: false };
  }

  if (HOST_PROMPTS.has(trimmed)) return { approved: true, plan: null };

  const wording = approvalWording(prompt);

  if (wording === undefined) return { approved: false };

  if (wording === "explicit") return { approved: true, plan: null };

  // wording such as "approve" or "go ahead" names no plan, so it approves only right after the assistant presented one
  const turn = transcript === undefined ? undefined : lastAssistantTurn(transcript, prompt);

  return turn !== undefined && presentsPlan(turn) ? { approved: true, plan: null } : { approved: false };
}

/**
 * reads the tail of a transcript the host supplied
 * @param path the absolute path from the hook payload
 * @returns its last `TRANSCRIPT_TAIL_BYTES`, or undefined when it cannot be read
 */
export function readTranscriptTail(path: unknown): string | undefined {
  if (typeof path !== "string" || !isAbsolute(path)) return undefined;

  let descriptor: number | undefined;

  try {
    descriptor = openSync(path, "r");

    const { size } = fstatSync(descriptor);
    const length = Math.min(size, TRANSCRIPT_TAIL_BYTES);
    const buffer = Buffer.alloc(length);

    readSync(descriptor, buffer, 0, length, size - length);

    return buffer.toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

if (import.meta.main) {
  const payload = JSON.parse(readFileSync(0, "utf8")) as { prompt?: unknown; transcript_path?: unknown; transcriptPath?: unknown };
  const prompt = typeof payload.prompt === "string" ? payload.prompt : "";

  process.stdout.write(`${JSON.stringify(decideSubmission(prompt, readTranscriptTail(payload.transcript_path ?? payload.transcriptPath)))}\n`);
}
