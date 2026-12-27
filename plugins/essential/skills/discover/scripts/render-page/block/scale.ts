import { drawTag } from "./tag.ts";
import { keyChip } from "../comparison/frame.ts";
import { escapeHtml } from "../escape.ts";
import { scaleAnswer } from "../question.ts";
import {
  optionalString,
  requireArray,
  requireFilledArray,
  requireObject,
  requirePercent,
  requireString,
} from "../validate.ts";

import type { Block, ScalePoint } from "../types.ts";

/**
 * draws what a position amounts to, so the scale shows its own differences
 * @param point the position
 * @param at JSON path of `point`, named verbatim by any refusal
 * @returns a bar, a stack of steps, or nothing where the author gave neither
 */
function drawMeasure(point: ScalePoint, at: string): string {
  if (point.includes !== undefined)
    return `<span class="scale-steps">${requireArray<string>(point.includes, `${at}.includes`)
      .map(
        (step, index) =>
          `<span>${escapeHtml(requireString(step, `${at}.includes[${index}]`))}</span>`,
      )
      .join("")}</span>`;

  return point.amount === undefined
    ? ""
    : `<span class="scale-bar" style="width:${requirePercent(point.amount, `${at}.amount`)}%"></span>`;
}

/**
 * draws a rating scale as one labelled radio per position, lowest first.
 *
 * every position carries its own wording, so a reader compares them where they
 * stand rather than working out what the middle of an unlabelled row means.
 * @param block the scale block
 * @param id the question id the radios share as their group name
 * @param path JSON path of `block`, named verbatim by any refusal
 * @returns the scale as HTML
 */
export function renderScale(
  block: Extract<Block, { type: "scale" }>,
  id: string,
  path: string,
): string {
  const points = requireFilledArray<ScalePoint>(block.points, `${path}.points`);
  const segments = points
    .map((point, index) => {
      const at = `${path}.points[${index}]`;
      requireObject<ScalePoint>(point, at);
      const value = requireString(point.value, `${at}.value`);
      const label = optionalString(point.label, `${at}.label`) ?? value;
      const answer = escapeHtml(scaleAnswer(index, points));
      const key = String(index + 1);

      return `<label class="scale-point" data-key="${key}"><span class="scale-top"><input type="radio" name="${escapeHtml(id)}" value="${escapeHtml(value)}" data-answer="${answer}" aria-label="${answer}"${point.recommended ? " data-recommended" : ""} />${keyChip(key)}</span>${drawMeasure(point, at)}<span class="scale-label">${escapeHtml(label)}</span>${point.recommended ? drawTag("Recommended") : ""}</label>`;
    })
    .join("");

  return `<div class="scale">${segments}</div>`;
}
