import { comparisonFrame, keyChip, keyOf, requireEvery } from "./frame.ts";
import { RenderError } from "../error.ts";
import { escapeHtml } from "../escape.ts";
import { slugOf } from "../id.ts";
import {
  optionalString,
  requireFilledArray,
  requireObject,
  requireOneOf,
  requireString,
} from "../validate.ts";

import type { Stretch, TimeBars, TimeRow } from "../types/picture.ts";
import type { AnswerKeys } from "./frame.ts";

/** the marker a note prints the slider's value at. */
const VALUE = "{value}";

/** step sizes a reader counts in without working anything out. */
const STEPS = [1, 2, 5, 10, 15, 20, 30, 50, 60, 100, 200, 500, 1000];

/** most ticks the scale carries before their labels run into each other. */
const MOST_TICKS = 7;

/** the scale every stretch is placed on, and what may move on it. */
interface Scale {
  /** the unit written after every number */
  unit: string;
  /** the end of the scale */
  max: number;
  /** where the limit stands, in the unit, where there is one */
  limit?: number;
  /** where the slider stands, in the unit, where there is one */
  value?: number;
}

/**
 * reads a number on the scale, refusing one that would leave it
 * @param value the author-supplied value
 * @param path JSON path of the value, named verbatim by the refusal
 * @param max the end of the scale
 * @returns the number
 */
function requireOnScale(value: unknown, path: string, max: number): number {
  if (typeof value !== "number" || !(value >= 0) || value > max)
    throw new RenderError(
      `${path}: required a number from 0 to ${max}, received ${JSON.stringify(value)}`,
    );

  return value;
}

/**
 * turns a value into a percentage of the scale
 * @param value the value, in the scale's unit
 * @param scale the scale
 * @returns the percentage, short enough to read in the markup
 */
function percent(value: number, scale: Scale): number {
  return Math.round((value / scale.max) * 1000) / 10;
}

/**
 * draws one stretch of a row.
 *
 * a stretch that follows the slider is sized by the sheet from the one custom
 * property the slider moves, so the runtime sets a number and redraws nothing.
 * One in a row that breaks at the limit stops there, however far the slider
 * goes.
 * @param stretch the stretch
 * @param path JSON path of `stretch`
 * @param scale the scale it sits on
 * @param breaks whether its row stops at the limit
 * @returns the stretch as HTML
 */
function drawStretch(
  stretch: Stretch,
  path: string,
  scale: Scale,
  breaks: boolean,
): string {
  requireObject<Stretch>(stretch, path);
  const is = requireOneOf(stretch.is, ["solid", "hatched"] as const, `${path}.is`);
  const from = percent(
    requireOnScale(stretch.from ?? 0, `${path}.from`, scale.max),
    scale,
  );
  const open = `<span class="cmp-stretch" data-is="${is}" style="left:${from}%;width:`;
  if (stretch.to !== "slider") {
    const to = requireOnScale(stretch.to, `${path}.to`, scale.max);

    return `${open}${Math.round((percent(to, scale) - from) * 10) / 10}%"></span>`;
  }
  if (scale.value === undefined)
    throw new RenderError(
      `${path}.to: follows a slider this picture does not have`,
    );
  const reach =
    breaks && is === "solid" ? "min(var(--value),var(--limit))" : "var(--value)";

  return `${open}calc(max(0,${reach} - ${from}) * 1%)"></span>`;
}

/**
 * draws a sentence with the slider's value in it
 * @param text the sentence, `{value}` standing for the value
 * @param scale the scale, whose value the sentence opens on
 * @returns the sentence as HTML, the value in an element the runtime rewrites
 */
function withValue(text: string, scale: Scale): string {
  return text
    .split(VALUE)
    .map(escapeHtml)
    .join(`<span data-cmp-value>${scale.value}</span>`);
}

/**
 * draws a sentence and the one that replaces it past the limit
 * @param now what holds up to the limit
 * @param past what holds beyond it, where that differs
 * @param path JSON path of whatever holds the two
 * @param scale the scale
 * @returns both sentences, of which the sheet shows one
 */
function eitherSide(
  now: string,
  past: string | undefined,
  path: string,
  scale: Scale,
): string {
  if (scale.value === undefined && `${now}${past ?? ""}`.includes(VALUE))
    throw new RenderError(
      `${path}: prints ${VALUE}, where a slider stands, and this picture has none`,
    );

  return past === undefined
    ? `<p>${withValue(now, scale)}</p>`
    : `<p data-when="within">${withValue(now, scale)}</p><p data-when="past">${withValue(past, scale)}</p>`;
}

/**
 * draws one answer's row
 * @param row the row
 * @param path JSON path of `row`
 * @param scale the scale it sits on
 * @param keys the answers on offer
 * @returns the row as HTML
 */
function drawRow(
  row: TimeRow,
  path: string,
  scale: Scale,
  keys: AnswerKeys,
): string {
  requireObject<TimeRow>(row, path);
  const key = keyOf(row.option, `${path}.option`, keys);
  const past = optionalString(row.past, `${path}.past`);
  if (past !== undefined && scale.limit === undefined)
    throw new RenderError(`${path}.past: this picture sets no limit to pass`);
  const stretches = requireFilledArray<Stretch>(row.stretches, `${path}.stretches`)
    .map((stretch, index) =>
      drawStretch(stretch, `${path}.stretches[${index}]`, scale, past !== undefined),
    )
    .join("");
  const line = scale.limit === undefined ? "" : '<span class="cmp-limit"></span>';
  const broken = past === undefined ? "" : '<span class="cmp-break"></span>';
  const note = eitherSide(requireString(row.note, `${path}.note`), past, path, scale);

  return `<div class="cmp-row" data-o="${key}"${past === undefined ? "" : " data-breaks"}>${keyChip(key)}<div><span class="sr-only">${escapeHtml(row.option)}: </span><div class="cmp-track" aria-hidden="true">${stretches}${broken}${line}</div><div class="cmp-note">${note}</div></div></div>`;
}

/**
 * draws the scale's ticks
 * @param scale the scale
 * @returns the axis as HTML
 */
function drawTicks(scale: Scale): string {
  const step =
    STEPS.find((size) => scale.max / size + 1 <= MOST_TICKS) ?? scale.max;
  const ticks = [...Array(Math.floor(scale.max / step) + 1).keys()]
    .map(
      (index) =>
        `<span style="left:${percent(index * step, scale)}%">${index * step} ${escapeHtml(scale.unit)}</span>`,
    )
    .join("");

  return `<div class="cmp-axis" aria-hidden="true"><span></span><div class="cmp-ticks">${ticks}</div></div>`;
}

/**
 * draws answers as bars on one time scale
 * @param picture the picture as the author wrote it
 * @param path JSON path of `picture`, named verbatim by any refusal
 * @param keys the answers on offer
 * @returns the figure as HTML
 */
export function renderTimeBars(
  picture: TimeBars,
  path: string,
  keys: AnswerKeys,
): string {
  const { max, limit, slider } = picture;
  if (typeof max !== "number" || !(max > 0))
    throw new RenderError(
      `${path}.max: required a number above 0, received ${JSON.stringify(max)}`,
    );
  const scale: Scale = {
    unit: requireString(picture.unit, `${path}.unit`),
    max,
    limit: limit && requireOnScale(limit.at, `${path}.limit.at`, max),
    value: slider && requireOnScale(slider.value, `${path}.slider.value`, max),
  };
  const rows = requireFilledArray<TimeRow>(picture.rows, `${path}.rows`);
  const drawn = rows
    .map((row, index) => drawRow(row, `${path}.rows[${index}]`, scale, keys))
    .join("");
  requireEvery(rows.map(({ option }) => option), `${path}.rows`, keys);

  const unit = escapeHtml(scale.unit);
  const id = slugOf(path, "cmp");
  // the slider ships hidden: without the runtime it would move and change nothing
  const slide = slider
    ? `<div class="cmp-slide" data-cmp-slide hidden><label for="${id}">${escapeHtml(requireString(slider.label, `${path}.slider.label`))}</label><input type="range" id="${id}" min="${requireOnScale(slider.min, `${path}.slider.min`, max)}" max="${max}" value="${slider.value}" /><output for="${id}"><span data-cmp-value>${slider.value}</span> ${unit}</output></div>`
    : "";
  const limitName = limit
    ? `<div class="cmp-axis"><span></span><p class="cmp-limit-name"><span>${escapeHtml(requireString(limit.label, `${path}.limit.label`))}, ${limit.at} ${unit}</span></p></div>`
    : "";
  const hatched = optionalString(picture.key?.hatched, `${path}.key.hatched`);
  const legend = `<p class="cmp-key"><span><i data-is="solid"></i>${escapeHtml(requireString(picture.key?.solid, `${path}.key.solid`))}</span>${hatched ? `<span><i data-is="hatched"></i>${escapeHtml(hatched)}</span>` : ""}</p>`;
  const caption = optionalString(picture.caption, `${path}.caption`);
  const passed =
    scale.limit !== undefined && (scale.value ?? 0) > scale.limit;
  const style = [
    scale.value === undefined ? "" : `--value:${percent(scale.value, scale)}`,
    scale.limit === undefined ? "" : `--limit:${percent(scale.limit, scale)}`,
  ]
    .filter(Boolean)
    .join(";");

  return comparisonFrame("time-bars", {
    title: requireString(picture.title, `${path}.title`),
    attributes:
      ` data-cmp-max="${max}"` +
      (scale.limit === undefined ? "" : ` data-cmp-limit="${scale.limit}"`) +
      (scale.limit === undefined ? "" : ` data-past="${passed}"`) +
      (style ? ` style="${style}"` : ""),
    body: `${slide}<div class="cmp-rows">${limitName}${drawn}${drawTicks(scale)}</div>${legend}`,
    caption:
      caption &&
      eitherSide(caption, optionalString(picture.past, `${path}.past`), path, scale),
  });
}
