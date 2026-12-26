import { renderDiagram } from "./diagram.ts";
import { escapeHtml } from "./escape.ts";
import { noteControl } from "./section.ts";
import { requireObject, requireOneOf } from "./validate.ts";

import type { PageContext } from "./context.ts";
import type { DiagramBlock } from "./diagram/shape.ts";

/**
 * the map's name among the sections, whose notes are kept and listed by it.
 *
 * no section can take it, because a section's id never holds a dot.
 */
const MAP_ID = "board.map";

/**
 * draws the system the board is about, with the questions acting on it.
 *
 * the runtime reads it as one more section, so a reader can leave a note on it
 * or on words selected in it as they can anywhere else on the board.
 * @param map the map as the author wrote it
 * @param page what the map is drawn into
 * @returns the map as HTML
 */
export function renderMap(map: DiagramBlock, page: PageContext): string {
  requireObject<DiagramBlock>(map, "map");
  requireOneOf(map.type, ["diagram"] as const, "map.type");
  // the filter ships hidden, because only the runtime makes it dim anything
  const filter = page.asked.principles.length
    ? `<div class="map-filter" data-map-filter role="group" aria-label="Show the questions of one principle" hidden><button type="button" data-map-section="" aria-pressed="true">All</button>${page.asked.principles
        .map(
          ({ id, label }, index) =>
            `<button type="button" data-map-section="${escapeHtml(id)}" aria-pressed="false">${index + 1}. ${escapeHtml(label)}</button>`,
        )
        .join("")}</div>`
    : "";

  const drawing = renderDiagram(map, "map", page, {
    note: noteControl("Map"),
    controls: filter,
  });

  return `<section class="map" id="s-${MAP_ID}" data-map data-section data-section-id="${MAP_ID}" data-section-label="Map" data-section-title="${escapeHtml(map.title)}"><div data-section-body>${drawing}</div><ul class="note-list" data-note-list aria-label="Notes on Map"></ul></section>`;
}
