import {
  checkBasis,
  letterOf,
  requireNoQuestion,
  requirePicture,
} from "./basis.ts";
import { escapeHtml } from "./escape.ts";
import { requireFreshId, requireFreshRef } from "./id.ts";
import { renderInline } from "./inline.ts";
import { renderPicture } from "./picture.ts";
import { recommendedOf, responseAttribute } from "./question.ts";
import { freshLine } from "./reply.ts";
import { dispositionOf } from "./runtime/disposition.ts";
import { glyphOf, standingOf } from "./runtime/standing.ts";
import { optionalString, requireFilledArray, requireString } from "./validate.ts";
import { ANSWER_KIND } from "./vocabulary.ts";

import type { CheckedBasis } from "./basis.ts";
import type { PageContext } from "./context.ts";
import type { DrawBlock } from "./picture.ts";
import type { Block, QuestionBasis, QuestionDisplay } from "./types.ts";
import type { Question } from "./vocabulary.ts";

/** what each cost of taking an answer back is called on the card. */
const UNDO_WORD = { easy: "Easy", hard: "Hard" } as const;

/** everything a card is drawn from. */
export interface CardParts {
  /** the question */
  block: Question;
  /** JSON path of `block`, named verbatim by any refusal */
  path: string;
  /** what the card is drawn into */
  page: PageContext;
  /** the element holding the controls: a fieldset, or a div for a bare note */
  tag: "fieldset" | "div";
  /** draws the controls alone, given the question's id */
  body: (id: string) => string;
  /** how a block the card holds is drawn */
  draw: DrawBlock;
}

/** a question with every field a basis may carry, absent where its kind has none. */
type Based = Question & QuestionBasis & QuestionDisplay;

/**
 * draws the row a question is listed as, which stays on screen when it is shut.
 *
 * the state is words beside a shape, so neither rests on colour. Only those
 * words are marked live, because they change with the answer and a note's saved
 * place is counted in the text that does not; the name beside them can carry a
 * note like any other passage.
 * @param block the question
 * @param path JSON path of `block`
 * @param basis what the question rests on, checked
 * @returns the row as HTML
 */
function drawRow(block: Question, path: string, basis: CheckedBasis): string {
  const line = freshLine(block, path);
  const undo = basis.undo
    ? `<span class="ask-undo">${UNDO_WORD[basis.undo.how]} to undo</span>`
    : "";

  return `<summary class="ask-row"><span data-ask-glyph>${glyphOf(line)}</span><span class="q-ref">${escapeHtml(block.ref)}</span><span class="ask-label">${escapeHtml(block.label)}</span><span class="ask-state"><span data-ask-state data-live>${escapeHtml(standingOf(line))}</span>${undo}</span></summary>`;
}

/**
 * says which earlier answer decides whether the question matters
 * @param basis what the question rests on, checked
 * @returns the line as HTML, or nothing for a question that always matters
 */
function drawDependency({ dependency, after }: CheckedBasis): string {
  const cite = (id: string, ref: string): string =>
    `<a href="#qs-${escapeHtml(id)}">${escapeHtml(ref)}</a>`;
  const lines = [
    dependency &&
      `${dependency.mode === "only" ? "Matters only if" : "Not needed if"} ${cite(dependency.id, dependency.ref)} is “${escapeHtml(dependency.value)}”.`,
    after && `Answer ${cite(after.id, after.ref)} first.`,
  ].filter(Boolean);

  return lines.length ? `<p class="ask-depends">${lines.join(" ")}</p>` : "";
}

/**
 * names the recommendation the reason below it argues for
 * @param block the question
 * @returns the heading, lettered where the answers are
 */
function whyHeading(block: Question): string {
  if (block.type !== "choice") return "Why the board recommends this";
  const index = block.choices.findIndex(({ tags }) =>
    tags?.includes("Recommended"),
  );

  return index < 0 ? "What the board thinks" : `Why ${letterOf(index)}`;
}

/**
 * draws the three things a reader weighs a recommendation by.
 *
 * the reason, why it is still theirs, and what a wrong answer costs, side by
 * side under the answers so none of the three is read without the others.
 * @param block the question
 * @param path JSON path of `block`
 * @param basis what the question rests on, checked
 * @returns the strip as HTML, or nothing where the author said none of them
 */
function drawReasons(block: Based, path: string, basis: CheckedBasis): string {
  const { undo } = basis;
  const reasons = [
    [whyHeading(block), optionalString(block.recommendation, `${path}.recommendation`)],
    ["Why it is your call", optionalString(block.yourCall, `${path}.yourCall`)],
    ["Undo", undo && `${UNDO_WORD[undo.how]}. ${undo.why}`],
  ].flatMap(([heading, text]) =>
    text
      ? [`<div><dt>${heading}</dt><dd>${escapeHtml(text)}</dd></div>`]
      : [],
  );

  return reasons.length ? `<dl class="ask-why">${reasons.join("")}</dl>` : "";
}

/**
 * draws the evidence a question folds away
 * @param block the question
 * @param path JSON path of `block`
 * @param draw how a held block is drawn
 * @returns the fold as HTML, or nothing for a question that carries none
 */
function drawBackground(block: Based, path: string, draw: DrawBlock): string {
  if (block.background === undefined) return "";
  const blocks = requireFilledArray<Block>(block.background, `${path}.background`);
  requireNoQuestion(blocks, `${path}.background`);
  const held = blocks
    .map((inner, index) => draw(inner, `${path}.background[${index}]`))
    .join("");

  return `<details class="ask-background"><summary>Background</summary><div class="disclosure-body">${held}</div></details>`;
}

/**
 * draws the controls at a card's foot.
 *
 * the buttons ship hidden because only the runtime makes them do anything; the
 * link to the next question works without it.
 * @param block the question
 * @param page what the card is drawn into
 * @returns the foot as HTML
 */
function drawFoot(block: Question, page: PageContext): string {
  const order = [...page.asked.questions.values()];
  const next = order[order.findIndex((held) => held.block === block) + 1]?.block;
  const link =
    page.asked.indexed && next
      ? `<a class="btn" data-ask-next href="#qs-${escapeHtml(next.id)}">Next open: ${escapeHtml(`${next.ref} ${next.label}`)}</a>`
      : page.asked.indexed
        ? '<a class="btn" data-ask-next hidden></a>'
        : "";

  return `<div class="ask-foot" data-live><div><button type="button" class="btn quiet" data-ask-note hidden>Add a note</button><button type="button" class="btn quiet" data-ask-clear hidden>Leave open</button></div>${link}</div>`;
}

/**
 * writes the attributes the runtime reads a question's dependencies from
 * @param basis what the question rests on, checked
 * @returns the attributes, empty for a question that rests on no other
 */
function dependencyAttributes({ dependency, after }: CheckedBasis): string {
  return (
    (dependency
      ? ` data-depends-on="${escapeHtml(dependency.id)}" data-depends-mode="${dependency.mode}" data-depends-answer="${escapeHtml(dependency.answer)}" data-depends-reason="${escapeHtml(`${dependency.ref} is ${dependency.mode === "only" ? "not " : ""}${dependency.value}`)}"`
      : "") + (after ? ` data-after="${escapeHtml(after.id)}"` : "")
  );
}

/**
 * draws one question as a card that shuts down to a row.
 *
 * every kind opens here, so the identity the store, the index, the map and the
 * reply all read is written once. On a board drawn beside an index the cards
 * share a name, which is what makes the browser keep one open at a time; on a
 * smaller board there is nothing to lose one's place among, so all of them
 * open and none shuts another.
 * @param parts what the card is drawn from
 * @returns the card as HTML
 */
export function renderCard(parts: CardParts): string {
  const { block, path, page, tag, body, draw } = parts;
  const id = requireFreshId(block.id, path, "question", page.ids);
  const ref = requireFreshRef(block.ref, path, page.ids);
  const label = requireString(block.label, `${path}.label`);
  const ask = requireString(block.ask, `${path}.ask`);
  const based = block as Based;
  const controls = body(id);
  const basis = checkBasis(block, path, page.asked);
  requirePicture(block, path);

  const safeId = escapeHtml(id);
  // the ref and label belong to the group's accessible name, so a reader who
  // cannot see the row cites the question by the same words everyone else does
  const name = `<span class="sr-only">${escapeHtml(`${ref} · ${label}: `)}</span><span data-ask-words>${escapeHtml(ask)}</span>`;
  const heading =
    tag === "fieldset"
      ? `<legend class="ask-title"><h3>${name}</h3></legend>`
      : `<h3 class="ask-title"><label for="q-${safeId}">${name}</label></h3>`;
  const state =
    based.case === undefined
      ? ""
      : `<p class="ask-case">${renderInline(based.case, `${path}.case`)}</p>`;
  const picture = renderPicture(based, path, draw);
  // panels compare by standing side by side, which half a card has no room for
  const isUnder = based.picture?.type === "variants";
  const grid = picture
    ? `<div class="ask-grid${isUnder ? " is-stacked" : ""}"><div>${controls}</div><div class="ask-picture">${picture}</div></div>`
    : controls;
  const noPicture = based.noPicture
    ? `<p class="ask-no-picture">No picture: ${escapeHtml(based.noPicture)}</p>`
    : "";
  const first = page.asked.questions.keys().next().value === id;
  const { indexed } = page.asked;

  return (
    `<details class="ask" id="qc-${safeId}" data-ask="${safeId}" data-status="${dispositionOf(freshLine(block, path))}"${indexed ? ' name="asks"' : ""}${!indexed || first ? " open" : ""}>` +
    drawRow(block, path, basis) +
    // `tabindex` makes the card the target of every link to the question: a
    // fragment lands on an element the browser can focus, so the jump moves
    // the reading position and the keyboard together. `-1` keeps it out of
    // the tab order, where a card is not a control anyone tabs to
    `<${tag} class="question" id="qs-${safeId}" tabindex="-1"` +
    // the contract the answer saves under, not the block's own type: an
    // observations block is read and restored as the set of ticks it is
    ` data-question data-question-kind="${ANSWER_KIND[block.type]}"` +
    `${responseAttribute(block, path)} data-question-id="${safeId}"` +
    ` data-question-ref="${escapeHtml(ref)}" data-question-label="${escapeHtml(label)}"` +
    ` data-question-mark="${freshLine(block, path).mark}"${dependencyAttributes(basis)}>` +
    `${heading}${state}${drawDependency(basis)}${grid}${noPicture}` +
    drawReasons(based, path, basis) +
    drawBackground(based, path, draw) +
    `${drawFoot(block, page)}</${tag}></details>`
  );
}

/**
 * draws the button that ticks everything a checklist recommends
 * @param block the question
 * @param path JSON path of `block`
 * @returns the button, hidden until the runtime can press it, or nothing for a
 *   list that recommends none
 */
export function acceptButton(block: Question, path: string): string {
  if (block.type !== "checklist" || !recommendedOf(block, path).length) return "";
  const count = block.options.filter(({ recommended }) => recommended).length;

  return `<button type="button" class="btn" data-ask-accept hidden>Accept the ${count} recommended</button>`;
}
