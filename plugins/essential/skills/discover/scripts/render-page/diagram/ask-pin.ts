import { RenderError } from "../error.ts";
import { escapeHtml } from "../escape.ts";
import { freshLine } from "../reply.ts";
import { dispositionOf } from "../runtime/disposition.ts";
import { citedStanding, shapeOf } from "../runtime/standing.ts";
import { requireFilledArray, requireString } from "../validate.ts";

import type { AskedBoard } from "../basis.ts";
import type { AskPin } from "./shape.ts";

/** side of the shape that says where a pin's question stands, in px. */
const PIN_SHAPE = 12;
/** gap between a pin's shape and its code, in px. */
const SHAPE_GAP = 4;
/** width of one character of a code, in px: the mono face at .78rem. */
const CODE_CHARACTER = 7.5;
/**
 * width of a question's pin, in px.
 *
 * the shape and its gap take 16px, a citation code holds up to six characters,
 * which is 45px, and 5px of air a side keeps the longest one off the border.
 * Every pin is that wide, so a row of them lines up whatever the codes are.
 */
const PIN_WIDTH = 71;
/** height of a question's pin, in px: 24, the smallest target WCAG 2.2 SC 2.5.8 accepts. */
export const PIN_HEIGHT = 24;
/** gap between two pins of one box or arrow, in px. */
const PIN_GAP = 4;

/**
 * finds the questions a box or an arrow names, refusing one the board never asks
 * @param asks the ids the author wrote, or `undefined` where there are none
 * @param path JSON path of `asks`, named verbatim by any refusal
 * @param board what the board asks
 * @returns each question's pin, in the order given
 */
export function readAsks(
  asks: unknown,
  path: string,
  board: AskedBoard,
): AskPin[] {
  if (asks === undefined) return [];

  return requireFilledArray<string>(asks, path).map((entry, index) => {
    const at = `${path}[${index}]`;
    const id = requireString(entry, at);
    const held = board.questions.get(id);
    if (!held)
      throw new RenderError(
        `${at}: no question on this board has id ${JSON.stringify(id)}`,
      );

    return {
      id,
      section: held.section.id,
      line: freshLine(held.block, held.path),
    };
  });
}

/**
 * opens a pin's link, with what the runtime finds it and repaints it by
 * @param pin the question
 * @returns the link's opening tag
 */
function openPin({ id, section, line }: AskPin): string {
  return `<a class="ask-pin" href="#qs-${escapeHtml(id)}" data-ask-pin="${escapeHtml(id)}" data-pin-section="${escapeHtml(section)}" data-status="${dispositionOf(line)}">`;
}

/**
 * draws a pin as a link in the page's own text, for the list a phone shows
 * @param pin the question
 * @returns the link as HTML
 */
export function pinLink(pin: AskPin): string {
  const { line } = pin;

  return `${openPin(pin)}<svg class="glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false" data-pin-shape>${shapeOf(line)}</svg><span aria-hidden="true">${escapeHtml(line.ref)}</span><span class="sr-only" data-pin-name>${escapeHtml(citedStanding(line))}</span></a>`;
}

/**
 * measures a row of pins
 * @param count how many pins it holds
 * @returns its width in px, zero for a part no question acts on
 */
export function pinsWidth(count: number): number {
  return count ? count * PIN_WIDTH + (count - 1) * PIN_GAP : 0;
}

/**
 * draws the questions acting on one part of the graph as links inside it.
 *
 * a pin shows the shape its row and the index show, so where a question stands
 * never rests on the pin's colour, and its title says the same in words.
 * @param pins the questions
 * @param at the centre of the row, in px
 * @param at.x how far across the drawing
 * @param at.y how far down it
 * @returns the pins as SVG, or nothing for a part no question acts on
 */
export function drawAskPins(
  pins: AskPin[],
  at: { x: number; y: number },
): string {
  const width = pinsWidth(pins.length);

  return pins
    .map((pin, index) => {
      const x = Math.round(at.x - width / 2 + index * (PIN_WIDTH + PIN_GAP));

      const { line } = pin;
      const held = PIN_SHAPE + SHAPE_GAP + line.ref.length * CODE_CHARACTER;
      const start = x + (PIN_WIDTH - held) / 2;

      return `${openPin(pin)}<title data-pin-name>${escapeHtml(citedStanding(line))}</title><rect x="${x}" y="${at.y - PIN_HEIGHT / 2}" width="${PIN_WIDTH}" height="${PIN_HEIGHT}" rx="7" /><g data-pin-shape transform="translate(${start} ${at.y - PIN_SHAPE / 2}) scale(${PIN_SHAPE / 16})">${shapeOf(line)}</g><text x="${start + PIN_SHAPE + SHAPE_GAP}" y="${at.y}" dominant-baseline="central">${escapeHtml(line.ref)}</text></a>`;
    })
    .join("");
}
