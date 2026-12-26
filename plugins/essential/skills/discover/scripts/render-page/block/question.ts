import { renderScale } from "./scale.ts";
import { renderTags } from "./tag.ts";
import { renderTradeoff } from "./tradeoff.ts";
import { letterOf } from "../basis.ts";
import { acceptButton, renderCard } from "../card.ts";
import { keyChip } from "../comparison/frame.ts";
import { escapeHtml } from "../escape.ts";
import { defaultsOf, labelsOf } from "../question.ts";
import { NONE, VERDICT_WORDS } from "../runtime/reply.ts";
import {
  optionalString,
  requireFilledArray,
  requireObject,
  requireString,
} from "../validate.ts";

import type { PageContext } from "../context.ts";
import type { DrawBlock } from "../picture.ts";
import type { Choice, Option } from "../types.ts";
import type { Question } from "../vocabulary.ts";

/**
 * the kinds drawn here.
 *
 * `observations` and `quiz` open through `renderCard` and then draw their own
 * bodies, because neither is a control this dispatcher would recognise:
 * one is a set of cards and the other carries an answer key.
 */
type Drawn = Exclude<Question, { type: "observations" | "quiz" }>;

/**
 * draws one of a decision's two verdict buttons
 * @param verdict the verdict the button stores when pressed
 * @param word the text on the button
 * @param preset whether the button is what the reader gets by pressing nothing
 * @returns the button
 */
function verdictButton(
  verdict: keyof typeof VERDICT_WORDS,
  word: string,
  preset: boolean,
): string {
  // named for the runtime only when relabelled, because the runtime falls back
  // on the same default word and an unlabelled board must render unchanged
  const named =
    word === VERDICT_WORDS[verdict]
      ? ""
      : ` data-verdict-label="${escapeHtml(word)}"`;
  // the badge says so on the page; the attribute tells the runtime, which must
  // neither count the question as outstanding nor offer to answer it
  const [flag, badge] = preset
    ? [" data-default", '<span class="badge">Default</span>']
    : ["", ""];

  return `<button type="button" class="verdict" data-verdict="${verdict}" aria-pressed="false"${named}${flag}>${escapeHtml(word)}${badge}</button>`;
}

/**
 * draws a choice's answers, one row each so they are compared down one line
 * @param block the choice
 * @param path JSON path of `block`, named verbatim by any refusal
 * @param id the question id the radios share as their group name
 * @returns the answers as HTML
 */
function drawChoices(
  block: Extract<Drawn, { type: "choice" }>,
  path: string,
  id: string,
): string {
  const options = requireFilledArray<Choice>(block.choices, `${path}.choices`)
    .map((choice, index) => {
      const at = `${path}.choices[${index}]`;
      requireObject<Choice>(choice, at);
      const value = requireString(choice.value, `${at}.value`);
      const summary = optionalString(choice.summary, `${at}.summary`);
      // the label wraps the radio, so without the split below every word on
      // the row would become the radio's accessible name. The detail moves to
      // aria-describedby rather than being dropped: aria-label alone would
      // shorten the name by hiding the trade-offs from a screen reader
      // entirely. Both attributes or neither. The `qo-` prefix is the options'
      // alone, so no option's id can collide with a question's, and every one
      // ends in its index or a fixed suffix after it, so two questions can
      // never draw the same one
      const detailId = `qo-${escapeHtml(id)}-${index}`;
      const tags = renderTags(choice.tags, `${detailId}-tags`, at);
      const tradeoffs = `${renderTradeoff(choice.pros, "pros", "Get", `${at}.pros`)}${renderTradeoff(choice.cons, "cons", "Pay", `${at}.cons`)}`;
      const describedBy = [
        summary ? `${detailId}-summary` : "",
        tradeoffs ? detailId : "",
        tags ? `${detailId}-tags` : "",
      ]
        .filter(Boolean)
        .join(" ");
      // the runtime reads this to tell a confirmed recommendation from an
      // override; the word beside the name says the same to the reader, but
      // the reply needs a value it can compare
      const suggested = (choice.tags ?? []).includes("Recommended")
        ? " data-recommended"
        : "";
      const key = letterOf(index);

      // a label's content model is phrasing content, so everything inside is a
      // span made list-like by the sheet
      return `<label class="choice" data-key="${key}"><input type="radio" name="${escapeHtml(id)}" value="${escapeHtml(value)}"${suggested}${describedBy ? ` aria-label="${escapeHtml(value)}" aria-describedby="${describedBy}"` : ""} />${keyChip(key)}<span class="choice-body"><span class="choice-head"><strong>${escapeHtml(value)}</strong>${tags}</span>${summary ? `<small id="${detailId}-summary">${escapeHtml(summary)}</small>` : ""}${tradeoffs ? `<span class="tradeoffs" id="${detailId}">${tradeoffs}</span>` : ""}</span></label>`;
    })
    .join("");

  return `<div class="choices">${options}</div>`;
}

/**
 * reads a checklist's options, refusing any that is malformed
 * @param block the checklist
 * @param path JSON path of `block`, named verbatim by any refusal
 * @returns the options, with one that wants none of them always among them
 */
function readOptions(
  block: Extract<Drawn, { type: "checklist" }>,
  path: string,
): Option[] {
  const authored = requireFilledArray<Option>(
    block.options,
    `${path}.options`,
  ).map((option, index) => {
    const at = `${path}.options[${index}]`;
    requireObject<Option>(option, at);

    return {
      value: requireString(option.value, `${at}.value`),
      summary: optionalString(option.summary, `${at}.summary`),
      recommended: option.recommended === true,
    };
  });

  // boxes left empty read as a question nobody answered, so wanting none of
  // them needs a box of its own
  return authored.some(({ value }) => NONE.test(value))
    ? authored
    : [...authored, { value: "None" }];
}

/**
 * draws a checklist as rows, each showing what ticking it leads to.
 *
 * the effect of a tick is drawn by the sheet from the tick itself, both words
 * shipping in the markup, so the list is its own picture with scripting off.
 * @param block the checklist
 * @param path JSON path of `block`, named verbatim by any refusal
 * @param id the question id the boxes share as their name
 * @returns the list as HTML
 */
function drawChecklist(
  block: Extract<Drawn, { type: "checklist" }>,
  path: string,
  id: string,
): string {
  const { effect } = block;
  const at = `${path}.effect`;
  const words = effect && {
    heading: requireString(
      requireObject<typeof effect>(effect, at).heading,
      `${at}.heading`,
    ),
    ticked: requireString(effect.ticked, `${at}.ticked`),
    unticked: requireString(effect.unticked, `${at}.unticked`),
  };
  const outcome = words
    ? `<span class="tick-effect"><span class="tick-when">${escapeHtml(words.heading)}: </span><span data-when="ticked">${escapeHtml(words.ticked)}</span><span data-when="unticked">${escapeHtml(words.unticked)}</span></span>`
    : "";
  const rows = readOptions(block, path)
    .map(
      ({ value, summary, recommended }, index) =>
        `<label class="tick"><input type="checkbox" name="${escapeHtml(id)}" value="${escapeHtml(value)}"${recommended ? " data-recommended" : ""} />${keyChip(letterOf(index))}<strong>${escapeHtml(value)}${recommended ? ' <span class="recommended">Recommended</span>' : ""}</strong><small>${escapeHtml(summary ?? "")}</small>${NONE.test(value) ? "" : outcome}</label>`,
    )
    .join("");
  const head = words
    ? `<p class="tick-head" aria-hidden="true"><span></span><span></span><span></span><span></span><span>${escapeHtml(words.heading)}</span></p>`
    : "";

  return `<div class="ticks"${words ? " data-effect" : ""}>${head}${rows}</div>${acceptButton(block, path)}`;
}

/**
 * draws one question, dispatching on the kind of answer it asks for.
 *
 * all five share `renderCard`'s shell, so what is written here is the control
 * alone: putting the control beside the shell is what makes the difference
 * between the kinds readable.
 * @param block the question block
 * @param path JSON path of `block`, named verbatim by any refusal
 * @param page what the block is rendered into
 * @param draw how a block the card holds is drawn
 * @returns the question as HTML
 */
export function renderQuestion(
  block: Drawn,
  path: string,
  page: PageContext,
  draw: DrawBlock,
): string {
  const card = (tag: "fieldset" | "div", body: (id: string) => string): string =>
    renderCard({ block, path, page, tag, body, draw });

  switch (block.type) {
    case "choice":
      return card("fieldset", (id) => drawChoices(block, path, id));
    case "checklist":
      return card("fieldset", (id) => drawChecklist(block, path, id));
    case "scale":
      return card("fieldset", (id) => renderScale(block, id, path));
    case "decision":
      return card("fieldset", (id) => {
        const placeholder =
          optionalString(block.placeholder, `${path}.placeholder`) ?? "";
        const labels = labelsOf(block, path);
        // a follow-up that declares a default asks for nothing when left
        // alone, so its approve button is what the reader gets without
        // pressing anything, and it says so
        const preset = defaultsOf(block, path);

        // the note starts hidden so a page opened without JavaScript shows the
        // ask alone
        return `<div class="verdicts">${verdictButton("approve", labels.approve, preset)}${verdictButton("change", labels.change, false)}</div><div class="verdict-note" data-verdict-note hidden><label for="q-${escapeHtml(id)}">${escapeHtml(labels.note)}</label><textarea id="q-${escapeHtml(id)}" placeholder="${escapeHtml(placeholder)}"></textarea></div>`;
      });
    case "note":
      return card("div", (id) => {
        const placeholder =
          optionalString(block.placeholder, `${path}.placeholder`) ?? "";
        const nothing = optionalString(block.nothing, `${path}.nothing`);

        return `<textarea id="q-${escapeHtml(id)}" placeholder="${escapeHtml(placeholder)}"></textarea>${nothing ? `<button type="button" class="btn" data-ask-nothing="${escapeHtml(nothing)}" hidden>${escapeHtml(nothing)}</button>` : ""}`;
      });
  }
}
