import { escapeHtml } from "./escape.ts";
import { renderInline } from "./inline.ts";
import {
  drawEdge,
  drawLegend,
  drawMarkers,
  drawNode,
  drawPins,
  drawTextList,
} from "./diagram/draw.ts";
import { slugOf } from "./id.ts";
import { pinFrame, renderPins } from "./block/pin.ts";
import { leastWidth, renderParts } from "./diagram/parts.ts";
import { place } from "./diagram/place.ts";
import { EDGE_KINDS } from "./diagram/vocabulary.ts";
import { requireString } from "./validate.ts";

import type { PageContext } from "./context.ts";
import type { DiagramBlock } from "./diagram/shape.ts";

/**
 * renders a `diagram` block as inline SVG, with its parts as a list beside it.
 *
 * the drawing shrinks a little to fit its column. Past the point where its
 * words would be too small to read, the sheet shows the list instead, so a
 * phone never gets one corner of a system and nothing to say there is more.
 * @param block the block as the author wrote it
 * @param path JSON path of the block, named verbatim by every refusal
 * @param page what the diagram is drawn into, whose questions it may name
 * @param map what the page's own map adds: a note control beside its title,
 *   the filter under it, and a list that starts closed, because it stands ahead
 *   of every question
 * @returns the figure's HTML, including its text alternative and legend
 */
export function renderDiagram(
  block: DiagramBlock,
  path: string,
  page: PageContext,
  map?: { note: string; controls: string },
): string {
  const title = requireString(block.title, `${path}.title`);
  const placement = place(block, path, page.asked);
  const slug = slugOf(path, "dg");
  const kinds = EDGE_KINDS.filter((kind) =>
    placement.edges.some((edge) => edge.kind === kind),
  );
  const size = { width: placement.nodeWidth, height: placement.nodeHeight };
  // a template rather than a hidden div, so the detail is inert until the
  // runtime clones it: nothing in it is focusable, findable, or read aloud
  // while it is not the node the reader asked about
  const detailed = block.nodes.filter((node) => node.detail !== undefined);
  const templates = detailed
    .map((node) => {
      const at = `${path}.nodes[${String(block.nodes.indexOf(node))}].detail`;

      return `<template data-diagram-detail="${escapeHtml(node.id)}"><div class="diagram-detail-card"><h4>${escapeHtml(node.label)}</h4><p>${renderInline(node.detail, at)}</p></div></template>`;
    })
    .join("");
  const host = detailed.length
    ? `<aside class="diagram-detail" data-diagram-detail-host aria-live="polite"><p class="diagram-detail-hint">Choose a box to read what it holds.</p></aside>${templates}`
    : "";

  const { layer, cards } = renderPins(block.pins ?? [], `${path}.pins`, slug);
  const least = leastWidth(placement.width);
  page.drawn.add(least);
  const caption =
    block.caption === undefined
      ? ""
      : `<p class="diagram-caption">${renderInline(block.caption, `${path}.caption`)}</p>`;

  const heading = `<h3 class="diagram-title" id="${slug}-title">${escapeHtml(title)}</h3>`;

  return [
    `<figure class="diagram" data-least="${least}" aria-labelledby="${slug}-title">`,
    map ? `<div class="map-heading">${heading}${map.note}</div>${map.controls}` : heading,
    drawTextList(placement),
    `<div class="diagram-frame">`,
    // the frame the pins measure against is the drawing itself, so a pin keeps
    // its place on the graph when a narrow column shrinks it
    pinFrame(
      [
        `<svg width="${placement.width}" height="${placement.height}" viewBox="0 0 ${placement.width} ${placement.height}" role="group" aria-label="${escapeHtml(title)}">`,
        drawMarkers(kinds, slug),
        placement.edges.map((edge) => drawEdge(edge, slug)).join(""),
        placement.nodes.map((node) => drawNode(node, size)).join(""),
        drawPins(placement),
        `</svg>`,
      ].join(""),
      layer,
    ),
    `</div>`,
    renderParts(placement, path, map === undefined),
    caption,
    cards,
    host,
    drawLegend(placement),
    `</figure>`,
  ].join("");
}
