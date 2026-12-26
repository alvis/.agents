import { escapeHtml } from "../escape.ts";
import { renderInline } from "../inline.ts";
import { syncAttribute } from "../sync.ts";
import { pinLink } from "./ask-pin.ts";
import { KIND_NOTE, ROLE_TAG } from "./vocabulary.ts";

import type { AskPin, PlacedNode, Placement } from "./shape.ts";

/**
 * the smallest a drawing is shown at, as a share of its natural size.
 *
 * its 13px labels are 11px there, the least that still reads at arm's length;
 * a column too narrow for that gets the list of parts instead.
 */
const LEAST_SCALE = 0.85;

/** what the frame around a drawing takes from its width, in px: padding and border on both sides. */
const FRAME = 15;

/**
 * works out the narrowest column a drawing can be shown in
 * @param width the drawing's natural width, in px
 * @returns the column's width, in px
 */
export function leastWidth(width: number): number {
  return Math.ceil(width * LEAST_SCALE) + FRAME;
}

/**
 * writes the rules that swap a drawing for its list of parts.
 *
 * the switch depends on the drawing's own width, which no rule written ahead
 * of the board can know, so a page carries one for each width it draws.
 * @param widths the narrowest column each drawing on the page can be shown in
 * @returns the rules, empty for a page that draws nothing
 */
export function partsCss(widths: Set<number>): string {
  return [...widths]
    .map((width) => {
      const at = `.diagram[data-least="${width}"]`;

      return `@container diagram (width < ${width}px){${at} :is(.diagram-frame,.diagram-legend,.diagram-detail,.dg-text){display:none} ${at} .dg-fold{display:block} ${at}:has(.dg-fold:not([open])) .map-filter{display:none}}`;
    })
    .join("\n");
}

/**
 * draws the questions acting on a part, as links in the page's own text
 * @param pins the questions
 * @returns the links as HTML
 */
function links(pins: AskPin[]): string {
  return pins.map(pinLink).join("");
}

/**
 * lists a diagram's parts down the page, for a column too narrow to draw in.
 *
 * it says what the drawing says: each part with its place in the sequence, what
 * it is and does, where it leads, and the questions acting on it.
 * @param placement the diagram, already placed and so already checked
 * @param path JSON path of the block, named verbatim by any refusal
 * @param open whether the list opens with the page
 * @returns the list as HTML
 */
export function renderParts(
  placement: Placement,
  path: string,
  open: boolean,
): string {
  const { nodes, edges } = placement;
  const asked = [...nodes, ...edges].some(({ pins }) => pins.length);
  const leadsOf = (node: PlacedNode): string =>
    edges
      .filter(({ from }) => from.id === node.id)
      .map(
        ({ to, kind, label, pins }) =>
          `<li><span>→ ${escapeHtml(to.label)}: ${escapeHtml(label ?? KIND_NOTE[kind])}</span>${links(pins)}</li>`,
      )
      .join("");
  const items = nodes
    .map((node, index) => {
      const { label, role, step, tie, note, detail, pins } = node;
      const leads = leadsOf(node);

      return [
        `<li${tie === undefined ? "" : syncAttribute("tie", tie)}><p>${step === undefined ? "" : `<span class="dg-part-step">${step}</span>`}<strong>${escapeHtml(label)}</strong><span class="dg-part-role">${ROLE_TAG[role]}</span>${links(pins)}</p>`,
        note ? `<p class="dg-part-note">${escapeHtml(note)}</p>` : "",
        detail === undefined
          ? ""
          : `<p class="dg-part-note">${renderInline(detail, `${path}.nodes[${index}].detail`)}</p>`,
        leads ? `<ul>${leads}</ul>` : "",
        "</li>",
      ].join("");
    })
    .join("");

  return `<details class="dg-fold"${open ? " open" : ""}><summary>${nodes.length} parts${asked ? ", and the questions about each" : ""}</summary><ul class="dg-parts">${items}</ul></details>`;
}
