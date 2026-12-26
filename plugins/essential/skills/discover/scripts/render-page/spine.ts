import { COPY_ICONS } from "./copy.ts";
import { escapeHtml } from "./escape.ts";
import { asksIn } from "./reply.ts";
import { sectionState } from "./runtime/outline.ts";
import { glyph, glyphOf, standingOf } from "./runtime/standing.ts";
import { SCHEME_ICONS } from "./scheme.ts";
import { requireString } from "./validate.ts";

import type { Ask } from "./reply.ts";
import type { Mark } from "./runtime/reply.ts";
import type { PageData, Section } from "./types.ts";

/** what each kind of open question asks of the reader, in the opening's count. */
const TRIAGE: readonly (readonly [Mark, string])[] = [
  ["call", "need your judgement"],
  ["follows", "follow from a principle"],
  ["words", "need your words"],
];

/**
 * lists every question a board asks, section by section
 * @param sections the page's sections
 * @returns each section with its questions, in reading order
 */
function asksBySection(sections: Section[]): { section: Section; asks: Ask[] }[] {
  return sections.map((section, index) => ({
    section,
    asks: asksIn(section.blocks, `sections[${index}].blocks`, section.id),
  }));
}

/**
 * counts what a board needs from the reader, by the kind of thing it needs.
 *
 * each count is a link to the first open question of its kind, so it is the
 * key to the shapes beside the questions and the way into the board at once.
 * Every link works from the markup; the runtime keeps the counts and the
 * targets current as the reader answers.
 * @param data the parsed presentation data
 * @returns the counts as HTML
 */
export function renderTriage(data: PageData): string {
  const asks = asksBySection(data.sections).flatMap((held) => held.asks);
  const links = TRIAGE.map(([mark, words]) => {
    const held = asks.filter(
      ({ line }) => line.mark === mark && line.response !== "follow-up",
    );
    const first = held[0];

    return first
      ? `<a class="triage-link" data-triage="${mark}" href="#qs-${escapeHtml(first.question.id)}">${glyph(mark)}<span><b data-triage-count>${held.length}</b> ${words}</span></a>`
      : "";
  }).join("");

  return `<p class="triage" data-triage-bar>${links}</p>`;
}

/**
 * draws one section's entry in the index, with the questions under it
 * @param section the section
 * @param asks the questions it asks
 * @param number the principle's number, or nothing for any other section
 * @returns the entry as HTML
 */
function renderGroup(section: Section, asks: Ask[], number?: number): string {
  const id = escapeHtml(section.id);
  const { state, tally } = sectionState(
    asks.map(({ disposition }) => disposition),
  );
  const links = asks
    .map(({ question, line }) => {
      const asked = escapeHtml(question.id);

      return `<li><a class="spine-link" data-spine-link="${asked}" href="#qs-${asked}"><span data-spine-glyph>${glyphOf(line)}</span><span class="q-ref">${escapeHtml(question.ref)}</span><span>${escapeHtml(question.label)}</span><span class="sr-only" data-spine-state>${escapeHtml(standingOf(line))}</span></a></li>`;
    })
    .join("");
  const name = number === undefined ? section.label : section.title;

  return `<li class="spine-group"${number === undefined ? "" : " data-spine-principle"}><a class="spine-name" data-section-link data-nav-section="${id}" data-nav-state="${state}" href="#s-${id}"><span class="spine-number">${number ?? ""}</span><span>${escapeHtml(name)}</span><span class="nav-tally">${tally}</span></a>${links ? `<ul data-spine-asks>${links}</ul>` : ""}</li>`;
}

/**
 * draws the index a board of many questions is read beside.
 *
 * it takes the drawer's place and its hooks: the reply, the notes, the colour
 * scheme and the run's other boards are the same controls in both. Wide, it
 * stands beside the page and never closes. Narrow, the sheet drops to a bar
 * whose button opens the same panel over the page, so nothing is drawn twice
 * except the copy button the bar keeps in reach.
 * @param data the parsed presentation data
 * @param boardSet the run's other boards, already drawn
 * @returns the index as HTML
 */
export function renderSpine(data: PageData, boardSet: string): string {
  const action = escapeHtml(requireString(data.action, "action"));
  let principles = 0;
  const held = asksBySection(data.sections);
  const groups = held
    .map(({ section, asks }) =>
      renderGroup(section, asks, section.principle ? (principles += 1) : undefined),
    )
    .join("");
  const asks = held.flatMap((entry) => entry.asks);
  const segments = asks
    .map(
      ({ question, disposition }) =>
        `<i data-segment="${escapeHtml(question.id)}" data-status="${disposition}"></i>`,
    )
    .join("");
  const progress = `<span data-progress>0 of ${asks.length} answered</span>`;
  const copy = (label: string): string =>
    `<button type="button" class="btn primary copy" data-copy>${COPY_ICONS}<span>${label}</span><span class="copy-state" data-copy-status role="status"></span></button>`;

  return `<aside class="spine" data-drawer data-spine aria-label="Board index">
<div class="spine-bar" data-drawer-bar>
<button type="button" class="btn" data-drawer-toggle aria-expanded="false" aria-controls="drawer-panel"><span data-drawer-hint>Index</span></button>
${progress}
${copy("Copy prompt")}
</div>
<div class="spine-panel" id="drawer-panel">
<div class="spine-head"><p>${action}</p><strong>${escapeHtml(requireString(data.title, "title"))}</strong></div>
<div class="spine-scroll">
<nav class="spine-nav" aria-label="Principles and questions"><ul>${groups}</ul></nav>
<div class="spine-notes"><h3 class="note-count" data-note-count>0 notes</h3><ul class="note-list" data-notes></ul><button type="button" class="note-clear" data-note-clear hidden>Clear all notes</button></div>
${boardSet}
</div>
<div class="spine-foot">
<p class="spine-progress">${progress}<span class="sr-only" id="drawer-count" data-unanswered-count aria-live="polite">${asks.length} unanswered</span></p>
<div class="spine-segments" aria-hidden="true">${segments}</div>
<button type="button" class="approve-rest" data-approve-rest hidden>Approve the unmarked questions</button>
${copy("Copy prompt for LLM coder")}
<div class="spine-tools"><button type="button" class="btn quiet" data-reply-open hidden>See reply</button><button type="button" class="btn quiet" data-open-all aria-pressed="false" hidden>Open all</button><button type="button" class="scheme" data-scheme-toggle data-scheme="auto">${SCHEME_ICONS}<span class="sr-only">Colour scheme: <span data-scheme-state>Auto</span></span></button></div>
</div>
</div>
</aside>`;
}
