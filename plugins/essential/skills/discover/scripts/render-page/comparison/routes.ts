import { comparisonFrame, keyChip, keyOf, requireEvery } from "./frame.ts";
import { escapeHtml } from "../escape.ts";
import {
  optionalString,
  requireFilledArray,
  requireObject,
  requireOneOf,
  requireString,
} from "../validate.ts";

import type { Routes } from "../types/picture.ts";
import type { AnswerKeys } from "./frame.ts";

/** one answer's row, as the author wrote it. */
type RouteRow = Routes["rows"][number];

/** one arrow, as the author wrote it. */
type RouteLink = RouteRow["links"][number];

/**
 * finds how far down its column an end sits, as a percentage.
 *
 * the arrows are drawn in a box stretched between two columns of names, so
 * every place is a share of the height rather than a pixel, and the names stay
 * real text at any width.
 * @param index the name's place in its column
 * @param count how many names the column holds
 * @returns the middle of that name's share
 */
function middleOf(index: number, count: number): number {
  return Math.round(((index + 0.5) / count) * 1000) / 10;
}

/**
 * draws one arrow and, where it goes to the wrong place, why it is wrong
 * @param link the arrow
 * @param path JSON path of `link`
 * @param picture the picture, whose names the arrow joins
 * @returns the line, and its head and words, which are not stretched with it
 */
function drawLink(
  link: RouteLink,
  path: string,
  picture: Routes,
): { line: string; head: string; said: string } {
  requireObject<RouteLink>(link, path);
  const from = requireOneOf(link.from, picture.from, `${path}.from`);
  const to = requireOneOf(link.to, picture.to, `${path}.to`);
  const wrong = optionalString(link.wrong, `${path}.wrong`);
  const y1 = middleOf(picture.from.indexOf(from), picture.from.length);
  const y2 = middleOf(picture.to.indexOf(to), picture.to.length);
  const kind = wrong === undefined ? "right" : "wrong";

  return {
    line: `<path data-link="${kind}" d="M0 ${y1}C45 ${y1} 55 ${y2} 98 ${y2}" />`,
    head: `<i class="cmp-head" data-link="${kind}" style="top:${y2}%"></i>${wrong === undefined ? "" : `<span class="cmp-why" style="top:${Math.round((y1 + y2) * 5) / 10}%">${escapeHtml(wrong)}</span>`}`,
    said: `${from} goes to ${to}${wrong === undefined ? "" : `, ${wrong}`}.`,
  };
}

/**
 * draws where each answer sends things
 * @param picture the picture as the author wrote it
 * @param path JSON path of `picture`, named verbatim by any refusal
 * @param keys the answers on offer
 * @returns the figure as HTML
 */
export function renderRoutes(
  picture: Routes,
  path: string,
  keys: AnswerKeys,
): string {
  const column = (names: string[], at: string): string =>
    `<ul>${requireFilledArray<string>(names, at)
      .map((name, index) => `<li>${escapeHtml(requireString(name, `${at}[${index}]`))}</li>`)
      .join("")}</ul>`;
  const from = column(picture.from, `${path}.from`);
  const to = column(picture.to, `${path}.to`);
  const rows = requireFilledArray<RouteRow>(picture.rows, `${path}.rows`);
  const drawn = rows
    .map((row, index) => {
      const at = `${path}.rows[${index}]`;
      requireObject<RouteRow>(row, at);
      const key = keyOf(row.option, `${at}.option`, keys);
      const links = requireFilledArray<RouteLink>(row.links, `${at}.links`).map(
        (link, position) => drawLink(link, `${at}.links[${position}]`, picture),
      );

      return `<div class="cmp-route" data-o="${key}"><p class="cmp-route-name">${keyChip(key)}<span>${escapeHtml(row.option)}</span></p><p class="sr-only">${escapeHtml(links.map(({ said }) => said).join(" "))}</p><div class="cmp-route-map" aria-hidden="true">${from}<div class="cmp-links"><svg viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">${links.map(({ line }) => line).join("")}</svg>${links.map(({ head }) => head).join("")}</div>${to}</div></div>`;
    })
    .join("");
  requireEvery(rows.map(({ option }) => option), `${path}.rows`, keys);
  const caption = optionalString(picture.caption, `${path}.caption`);

  return comparisonFrame("routes", {
    title: requireString(picture.title, `${path}.title`),
    body: `<div class="cmp-routes">${drawn}</div>`,
    caption: caption && `<p>${escapeHtml(caption)}</p>`,
  });
}
