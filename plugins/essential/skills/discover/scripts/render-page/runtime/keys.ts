import { isFolded, reveal } from "./fold.ts";
import { OPTION_KEYS } from "./option-key.ts";
import { questionOf } from "./question-of.ts";
import { isInDialog, isTyping } from "./selection.ts";

/** the question kinds whose options a key can choose. */
const KEYED = ["choice", "checklist", "scale"];

/**
 * reads the controls a key can reach in a question
 * @param field the question
 * @returns its options' controls, in the order they are drawn
 */
function optionsOf(field: HTMLElement): HTMLElement[] {
  if (!KEYED.includes(field.dataset.questionKind ?? "")) return [];

  return [...field.querySelectorAll<HTMLElement>("input")];
}

/**
 * reads which key chooses an option in a question.
 *
 * a scale's points already carry their ordinals as their visible labels, so the
 * key that picks one is the digit the reader can see. Labelling them a, b, c
 * as well would put two competing mnemonics on the same control.
 * @param field the question
 * @returns the keys that choose its options, in the order they are drawn
 */
function keysOf(field: HTMLElement): string[] {
  const count = optionsOf(field).length;
  const scale = field.dataset.questionKind === "scale";

  return [...Array(count).keys()].map((index) =>
    scale ? `${index + 1}` : (OPTION_KEYS[index] ?? ""),
  );
}

/** what may scroll sideways, where an arrow key then moves the reader along. */
const SCROLLERS =
  ".diagram-frame, .svg-frame, .image-drawing, .mermaid-canvas, .cmp-scroll, .table-wrap, .code, .tree, .math-display";

/** the inputs a reader presses rather than types into. */
const PRESSED = new Set<unknown>(["radio", "checkbox"]);

/**
 * tells whether a keystroke landed on a control that is pressed, not typed into
 * @param target what the event reached
 * @returns whether a letter means nothing to it
 */
function isPressed(target: EventTarget | null): boolean {
  return PRESSED.has((target as Partial<HTMLInputElement> | null)?.type);
}

/**
 * tells whether a keystroke landed in a box that an arrow key scrolls
 * @param target what the event reached
 * @returns whether the box has more to show and scrolls to it
 */
function isScrollable(target: EventTarget | null): boolean {
  const box = (target as Partial<HTMLElement> | null)?.closest?.(SCROLLERS);

  // a pin at the edge of a drawing reaches past a frame that does not scroll
  return (
    !!box &&
    box.scrollWidth > box.clientWidth &&
    getComputedStyle(box).overflowX !== "visible"
  );
}

/**
 * reads which way a key moves through the board.
 *
 * the letters move from anywhere. The arrows stand aside on a control or a
 * scrolling region, where they already mean something the reader expects.
 * @param event the keystroke
 * @returns 1 onwards, -1 back, 0 for any other key
 */
function stepOf(event: KeyboardEvent): number {
  const key = event.key.toLowerCase();
  if (key === "j") return 1;
  if (key === "k") return -1;
  if (isPressed(event.target) || isScrollable(event.target)) return 0;

  return key === "arrowright" ? 1 : key === "arrowleft" ? -1 : 0;
}

/**
 * moves between questions with J and K or the arrow keys, and answers the one
 * holding focus with the key its option wears.
 *
 * moving starts from wherever the reader last was. Answering needs more than
 * that: a letter acts only while focus is inside the question, because one
 * reached from memory could belong to a card the reader has scrolled away from
 * or shut, and would change an answer they cannot see.
 * @param fields every question on the page, in document order
 */
export function installKeys(fields: HTMLElement[]): void {
  if (!fields.length) return;

  for (const field of fields) {
    // a fieldset takes no focus of its own, and the reader has to land
    // somewhere for the next letter key to have a subject
    field.tabIndex = -1;
  }

  let current = -1;

  /**
   * moves to a question and puts the reader in it
   * @param index which question to move to
   */
  const go = (index: number): void => {
    const field = fields[index];
    if (!field) return;
    current = index;

    // focus and scroll on a question inside a closed disclosure do nothing the
    // reader can see, and the next letter key would then answer a card that is
    // not on screen
    reveal(field);
    field.focus({ preventScroll: true });
    // from the card's own top, because a card taller than the window centred in
    // it would open on the middle of its answers
    (field.closest("[data-ask]") ?? field).scrollIntoView({ block: "start" });
  };

  /**
   * moves on past every question an earlier answer has made unnecessary
   * @param step which way to move
   */
  const move = (step: number): void => {
    let index = current + step;
    while (
      fields[index]?.closest<HTMLElement>("[data-ask]")?.dataset.status ===
      "unneeded"
    )
      index += step;
    go(index);
  };

  // the reader clicking or tabbing into a question is the same statement of
  // where they are as arrowing to it, and treating it otherwise would make the
  // letter keys answer whichever question they last arrowed past
  document.addEventListener("focusin", (event) => {
    const field = questionOf(event.target);
    const index = field ? fields.indexOf(field) : -1;
    if (index >= 0) current = index;
  });

  document.addEventListener("keydown", (event) => {
    // a modified key belongs to the browser or the operating system, a reader
    // typing into a field is typing rather than driving, and a reader inside a
    // dialog is looking at the dialog rather than at the board behind it
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      (isTyping(event.target) && !isPressed(event.target)) ||
      isInDialog(event.target)
    )
      return;

    const step = stepOf(event);
    if (step) {
      event.preventDefault();
      move(step);

      return;
    }

    const field = questionOf(event.target);
    // focus can sit inside a card whose fold has just been shut around it
    if (!field || !fields.includes(field) || isFolded(field)) return;

    if (event.key === "a" || event.key === "A") {
      const approve = field.querySelector<HTMLElement>('[data-verdict="approve"]');
      if (approve) {
        event.preventDefault();
        // an assertion, not a toggle. The button under it is a toggle, but the
        // button is pressed while looking at it; this is reached blind, from
        // whichever card the arrows last landed on, and a second press that
        // withdrew the acceptance would leave the reply reporting a question
        // unanswered that the reader believes they accepted. Withdrawing is
        // still one press of the button itself
        if (approve.getAttribute("aria-pressed") !== "true") approve.click();

        return;
      }
    }

    const index = keysOf(field).indexOf(event.key.toLowerCase());
    const option = index < 0 ? undefined : optionsOf(field)[index];
    if (!option) return;

    event.preventDefault();
    // a click, not a checked assignment: it is what moves a radio and a
    // checkbox each in their own way and raises the events the page already
    // listens for, so nothing here has to know how an answer is recorded
    option.click();
  });
}
