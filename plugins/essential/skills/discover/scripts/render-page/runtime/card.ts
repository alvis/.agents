import { attributeOf } from "./attribute.ts";
import { dispositionOf } from "./disposition.ts";
import { glyphOf, standingOf } from "./standing.ts";

import type { AnswerLine } from "./reply.ts";

/** what a card's own controls do to the page around it. */
export interface CardHost {
  /** every question on the page, in reading order */
  fields: HTMLElement[];
  /** gives a question the board's own answer, as the reader's */
  accept: (field: HTMLElement) => void;
  /** answers a free-text question with the words its button carries */
  say: (field: HTMLElement, words: string) => void;
  /** opens a question again, whatever it holds */
  clear: (field: HTMLElement) => void;
  /** redraws and saves the page once an answer has moved */
  refresh: () => void;
}

/**
 * how long a card that has just opened waits before the page scrolls to it, in ms.
 *
 * the second press of a double press comes sooner than this, and on a page that
 * had moved it would land on whatever had slid under the pointer.
 */
const SETTLED = 300;

/**
 * finds the card a question sits in
 * @param field the question
 * @returns its card
 */
function cardOf(field: HTMLElement): HTMLDetailsElement {
  return field.closest<HTMLDetailsElement>("[data-ask]")!;
}

/**
 * keeps a card the reader has just opened on screen.
 *
 * one opened near the foot of the window would show its row and hide its answers.
 * @param card the card that opened
 */
function keepInView(card: HTMLElement): void {
  const { top } = card.getBoundingClientRect();
  if (top >= 0 && top < window.innerHeight / 2) return;

  card.scrollIntoView({ block: "start" });
}

/**
 * wires every card's controls, and keeps its row saying where it stands
 * @param host what the controls act through
 * @returns a repaint taking the same lines the reply is drawn from
 */
export function installCards(host: CardHost): (lines: AnswerLine[]) => void {
  const { fields } = host;

  for (const field of fields) {
    const press = (selector: string, act: (button: HTMLElement) => void): void => {
      const button = field.querySelector<HTMLElement>(selector);
      if (!button) return;
      button.hidden = false;
      button.addEventListener("click", () => {
        act(button);
        host.refresh();
      });
    };

    press("[data-ask-accept]", () => host.accept(field));
    press("[data-ask-nothing]", (button) =>
      host.say(field, attributeOf(button, "data-ask-nothing")),
    );
    press("[data-ask-clear]", () => {
      host.clear(field);
      // the button hides itself with the answer it cleared, which would drop
      // the keyboard back to the top of the page
      field.focus({ preventScroll: true });
    });
    // not on a jump, which scrolls for itself: only a press on the row
    const card = cardOf(field);
    card.querySelector("summary")!.addEventListener("click", () => {
      const wasOpen = card.open;
      // a click that only ends a selection opens nothing, so there is nothing
      // to bring into view
      setTimeout(() => {
        if (card.open && !wasOpen) keepInView(card);
      }, SETTLED);
    });
  }

  return (lines) => {
    for (const [index, line] of lines.entries()) {
      const field = fields[index]!;
      const card = cardOf(field);
      card.dataset.status = dispositionOf(line);
      card.querySelector<HTMLElement>("[data-ask-glyph]")!.innerHTML = glyphOf(line);
      card.querySelector<HTMLElement>("[data-ask-state]")!.textContent = standingOf(line);
      field.querySelector<HTMLElement>("[data-ask-clear]")!.hidden = !line.value;
    }
  };
}
