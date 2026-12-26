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
  /** opens the reply, which is where a finished board leads */
  showReply: () => void;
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
 * finds the next question still waiting, after one and then round again
 * @param lines every question as it stands
 * @param from the question to look on from
 * @returns its place, or -1 once nothing is waiting
 */
export function nextOpen(lines: AnswerLine[], from: number): number {
  const order = lines.map((_, step) => (from + 1 + step) % lines.length);

  return (
    order.find(
      (index) =>
        index !== from &&
        ["suggested", "unanswered"].includes(dispositionOf(lines[index]!)),
    ) ?? -1
  );
}

/**
 * brings a card on screen where its answers would be out of sight.
 *
 * one opened near the foot of the window shows little but its row, and one the
 * reader had scrolled into starts above the window once it stands alone.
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
    field
      .querySelector<HTMLElement>("[data-ask-next]")
      ?.addEventListener("click", (event) => {
        const next = event.currentTarget as HTMLElement;
        if (next.dataset.askNext !== "reply") return;
        event.preventDefault();
        host.showReply();
      });

    // not on a jump, which scrolls for itself: only a press on the row
    const card = cardOf(field);
    card.querySelector("summary")!.addEventListener("click", () => {
      const wasOpen = card.open;
      const { top } = card.getBoundingClientRect();
      // the open card above has shut by then, and everything under it moved up
      setTimeout(() => {
        if (card.open && !wasOpen)
          window.scrollBy({
            top: card.getBoundingClientRect().top - top,
            behavior: "instant",
          });
      }, 0);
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

      const next = field.querySelector<HTMLElement>("[data-ask-next]");
      if (!next) continue;
      const to = nextOpen(lines, index);
      const waiting = lines[to];
      next.hidden = false;
      next.dataset.askNext = waiting ? "" : "reply";
      next.setAttribute(
        "href",
        waiting ? `#qs-${attributeOf(fields[to], "data-question-id")}` : "#",
      );
      next.textContent = waiting
        ? `Next open: ${waiting.ref} ${waiting.label}`
        : "Read the reply";
    }
  };
}

/**
 * lets the reader have every card open at once, or one at a time again.
 *
 * the browser shuts a card when another of the same name opens, so sharing the
 * name is the whole of the difference between the two. Going back to one keeps
 * the card the reader had reached, or the first where they had reached none.
 * @param button the control, which ships hidden
 * @param cards every card on the page
 */
export function installOpenAll(
  button: HTMLElement,
  cards: HTMLDetailsElement[],
): void {
  const name = attributeOf(cards[0], "name");
  button.hidden = false;
  button.addEventListener("click", () => {
    const all = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(all));
    button.textContent = all ? "One by one" : "Open all";
    const reached = cards.findLast(
      (card) => card.getBoundingClientRect().top < window.innerHeight / 2,
    );
    for (const card of cards) {
      if (all) card.removeAttribute("name");
      card.open = all || card === (reached ?? cards[0]);
      if (!all) card.setAttribute("name", name);
    }
    if (!all && reached) keepInView(reached);
  });
}

/**
 * opens what the page keeps shut while it prints, then puts it back.
 *
 * paper has nothing to press, so a card left shut would be a question missing
 * from the page.
 * @param folds the cards, and whatever else the page folds away for itself
 */
export function installPrint(folds: HTMLDetailsElement[]): void {
  let before: { fold: HTMLDetailsElement; open: boolean; name: string | null }[] = [];
  window.addEventListener("beforeprint", () => {
    before = folds.map((fold) => ({ fold, open: fold.open, name: fold.getAttribute("name") }));
    // the browser allows only one of a name to be open
    for (const fold of folds) fold.removeAttribute("name");
    for (const fold of folds) fold.open = true;
  });
  window.addEventListener("afterprint", () => {
    for (const { fold, open } of before) fold.open = open;
    for (const { fold, name } of before) if (name !== null) fold.setAttribute("name", name);
  });
}
