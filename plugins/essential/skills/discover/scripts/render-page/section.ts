import { opposedBy, requireBearing } from "./basis.ts";
import { renderBlock } from "./block.ts";
import { RenderError } from "./error.ts";
import { escapeHtml } from "./escape.ts";
import { requireFreshId } from "./id.ts";
import { renderInline } from "./inline.ts";
import { UNCOVERED, asksIn, opensWithQuestions } from "./reply.ts";
import { STATE_WORD } from "./runtime/outline.ts";
import {
  optionalString,
  requireArray,
  requireObject,
  requireString,
} from "./validate.ts";
import { QUESTION_TYPES } from "./vocabulary.ts";

import type { PageContext } from "./context.ts";
import type { Ask } from "./reply.ts";
import type { Block, QuestionBasis, Section } from "./types.ts";
import type { Question } from "./vocabulary.ts";

/** the questions that ask the reader to settle something rather than say it. */
const SETTLING_TYPES: readonly Block["type"][] = ["choice", "decision"];

/**
 * blocks that carry no case of their own: a question, a quiz's gate, and a
 * probe ask or score, and a ledger keeps every row's record behind its own
 * fold, so the reader sees only codes and status words until they open one.
 */
const CASELESS_TYPES: readonly Block["type"][] = [...QUESTION_TYPES, "gate", "probe", "ledger"];

/**
 * draws one section, numbering it and drawing every block it holds
 * @param section the section to draw
 * @param index the section's zero-based position, which sets its number
 * @param page what the section is rendered into: claimed ids, and the files
 *   the CLI layer already read
 * @returns the section as HTML
 */
export function renderSection(section: Section, index: number, page: PageContext): string {
  const at = `sections[${index}]`;
  requireObject<Section>(section, at);
  const id = requireFreshId(section.id, at, "section", page.ids);
  const label = escapeHtml(requireString(section.label, `${at}.label`));
  const title = escapeHtml(requireString(section.title, `${at}.title`));
  const kicker = kickerOf(section, index, at, page);
  const body = requireArray<Block>(section.blocks, `${at}.blocks`)
    .map((block, position) =>
      renderBlock(block, `${at}.blocks[${position}]`, page),
    )
    .join("");
  // a principle the reader is asked to agree with has to say why it holds, and
  // that is what its lede is
  if (section.principle && section.lede === undefined)
    throw new RenderError(
      `${at}.lede: a principle says why it holds in its lede, received undefined`,
    );
  const lede =
    section.lede === undefined
      ? ""
      : `<p class="section-lede">${renderInline(section.lede, `${at}.lede`)}</p>`;
  // checked once the blocks have been through their own refusals, so a
  // malformed block is named for what is wrong with it rather than for the
  // question it fails to explain
  requireCaseStated(section.blocks, `${at}.blocks`, section.lede !== undefined);
  // read after the body is drawn, so every question the chips name has been
  // through its own refusals and has an id, a ref and a label worth linking to.
  // chips under a title that is followed directly by its cards repeat what is
  // already on screen, and beside an index they repeat the index
  const asks =
    page.asked.indexed ||
    opensWithQuestions(section.blocks, `${at}.blocks`)
      ? ""
      : renderAsks(asksIn(section.blocks, `${at}.blocks`));
  const stance = section.principle ? renderStance(section, at, page) : "";

  return `<section class="section" id="s-${escapeHtml(id)}" data-section data-section-id="${escapeHtml(id)}" data-section-label="${label}" data-section-title="${title}"${section.principle ? ` data-principle="${page.asked.principles.indexOf(section) + 1}"` : ""}><div class="section-heading"><p class="section-no">${kicker}</p><h2>${title}</h2>${noteControl(label)}</div>${lede}${stance}${asks}<div class="section-body" data-section-body>${body}</div><ul class="note-list" data-note-list aria-label="Notes on ${label}"></ul></section>`;
}

/**
 * writes the line above a section's heading.
 *
 * on a board that states principles it says which one this is, or that these
 * questions belong to none, so a reader deep in a long board always knows
 * which idea they are answering under. Elsewhere it is the section's number.
 * The section's own eyebrow follows whichever it is.
 * @param section the section
 * @param index the section's zero-based position
 * @param at JSON path of `section`
 * @param page what the section is rendered into
 * @returns the line, escaped
 */
function kickerOf(
  section: Section,
  index: number,
  at: string,
  page: PageContext,
): string {
  const eyebrow = optionalString(section.eyebrow, `${at}.eyebrow`);
  const own = eyebrow ? ` · ${escapeHtml(eyebrow)}` : "";
  const { principles, questions } = page.asked;
  const place = principles.indexOf(section);
  if (place >= 0) return `Principle ${place + 1} of ${principles.length}${own}`;
  const asks = [...questions.values()].some(
    (held) => held.section === section && held.block.response !== "follow-up",
  );
  if (principles.length && asks) return `${UNCOVERED}${own}`;

  return `${String(index + 1).padStart(2, "0")}${own}`;
}

/**
 * draws what a principle argues against, and where the reader takes a side.
 *
 * the answers it argues against come first: a principle nobody could disagree
 * with settles nothing, and naming what it rules out is how a reader tells.
 * The buttons ship hidden because only the runtime makes them do anything.
 * @param section the section stating the principle
 * @param at JSON path of `section`
 * @param page what the section is rendered into
 * @returns the line and the controls as HTML
 */
function renderStance(section: Section, at: string, page: PageContext): string {
  requireBearing(section, at, page.asked);
  const { id, ref, options, answers } = opposedBy(section, at, page.asked);
  const named = options
    .map(({ place, value }) => `${place ? `${place}, ` : ""}“${escapeHtml(value)}”`)
    .join("; ");

  return `<p class="principle-against">Argues against <a href="#qs-${escapeHtml(id)}">${escapeHtml(ref)}</a> ${named}</p><div class="principle-act" data-stance data-against="${escapeHtml(id)}" data-against-answers="${escapeHtml(JSON.stringify(answers))}" hidden><button type="button" class="btn" data-agree aria-pressed="false">Agree</button><button type="button" class="btn quiet" data-disagree aria-pressed="false">Disagree</button><small data-stance-note></small></div><textarea class="principle-reason" data-stance-reason aria-label="Why you disagree with this principle" placeholder="What is wrong with this principle? Its questions stay open." hidden></textarea>`;
}

/**
 * refuses a choice or decision the reader reaches before anything says what
 * it is about.
 *
 * a board is read cold, by someone who has seen none of the session, the
 * sources or the files it was written from, so a question has to arrive after
 * its case: its own `case`, a section lede, or a visible block ahead of it. A
 * closed disclosure counts only for what it holds itself: opening it to reach a
 * question shows its case too, but a reader who never opens it sees nothing
 * of it, so context there cannot be the only case for a question outside it.
 * An open disclosure and a `variants` panel are on screen, and count for what
 * follows them.
 * @param blocks the blocks to read, in reading order
 * @param at JSON path of `blocks`
 * @param stated whether the reader has already been given visible context
 * @returns whether the reader has been given visible context by the end
 */
function requireCaseStated(blocks: Block[], at: string, stated: boolean): boolean {
  let seen = stated;
  for (const [index, block] of blocks.entries()) {
    const path = `${at}[${index}]`;
    if (
      SETTLING_TYPES.includes(block.type) &&
      !seen &&
      (block as QuestionBasis).case === undefined
    )
      throw new RenderError(
        `${path}: ${block.type} ${(block as Question).ref} asks the reader to settle something the board has not explained; give it a "case" or its section a lede, or put the context it rests on ahead of it in a block the reader sees without opening a closed disclosure or ledger row`,
      );
    if (block.type === "disclosure") {
      const inside = requireCaseStated(block.blocks, `${path}.blocks`, seen);
      seen = block.open ? inside : seen;
    } else if (block.type === "variants")
      seen = block.items
        .map((item, panel) => requireCaseStated(item.blocks, `${path}.items[${panel}].blocks`, seen))
        .some(Boolean);
    else if (!CASELESS_TYPES.includes(block.type)) seen = true;
  }

  return seen;
}

/**
 * draws the questions a section asks as chips under its heading.
 *
 * a reader who skims the headings learns what is being asked of them and how
 * far along it is without reading a block. Each chip is a plain link to its
 * card, and its state word is text so the state never rests on colour; the
 * runtime repaints both as the reader answers, from the same lines that paint
 * the drawer.
 * @param asks the section's questions in reading order, nested ones included
 * @returns the chips as HTML, or nothing for a section that asks nothing
 */
function renderAsks(asks: Ask[]): string {
  if (!asks.length) return "";

  const chips = asks
    .map(({ question, disposition }) => {
      const id = escapeHtml(question.id);
      const ref = escapeHtml(question.ref);

      return `<a class="q-chip" href="#qs-${id}" data-heading-chip="${id}" data-status="${disposition}" title="${ref} · ${escapeHtml(question.label)}">${ref} <span class="q-chip-state">${STATE_WORD[disposition]}</span></a>`;
    })
    .join("");

  return `<p class="section-asks"><span class="section-asks-label">Asks</span>${chips}</p>`;
}

/**
 * draws the control that adds a note to a section.
 *
 * it ships in the markup rather than being built by the runtime, so a board
 * read with scripting off still shows that notes are a thing this page does,
 * and the control is in the tab order at first paint rather than after boot.
 * @param label the section's label, which names the control
 * @returns the control as HTML
 */
export function noteControl(label: string): string {
  return `<button type="button" class="note-add" data-note-add title="Note this section, or the passage you have selected"><svg class="note-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4.5 4.5h15v10.5h-8L7 19.5v-4.5H4.5z" /></svg><span class="note-tally" data-note-tally aria-hidden="true"></span><span class="sr-only">Add a note to ${label}</span></button>`;
}
